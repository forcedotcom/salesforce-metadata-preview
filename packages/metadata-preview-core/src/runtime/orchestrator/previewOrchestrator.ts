import { Connection } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { PreviewOrgRecord } from '../../sdk/previewStorage';
import { IProjectFiles } from '../../sdk/projectFiles';
import { OrgManager } from '../orgManager/orgManager';
import { SetupStepRegistry } from './setupStepRegistry';
import { SetupContext } from './contracts/setupContext';
import { StepConfigMap } from './contracts/setupStepConfig';
import { GetOrCreateOrgStep } from './steps/getOrCreateOrg';
import { DeployMetadataStep } from './steps/deployMetadata';
import { AssignPermissionsStep } from './steps/assignPermissions';
import { StagePlanner } from './stagePlanner';
import { HookSetupStep } from './hookSetupStep';
import { PreviewHook } from '../../sdk/previewHook';

/**
 * Handle returned by `setupPreviewOrg`: the connection to the prepared
 * preview org plus the underlying record. Engine threads it into the plugin
 * pipeline (`OrgUtilsImpl`, `getMetadataUIURL`, etc.).
 */
export interface PreviewSetupHandle {
  connection: Connection;
  record: PreviewOrgRecord;
  /**
   * The invocation's dynamic stage planner. The engine emits the final
   * "Grabbing the metadata URL..." stage through it after setup succeeds.
   */
  stagePlanner: StagePlanner;
}

/**
 * Outcome of `setupPreviewOrg`: either a usable handle, or a failure that
 * preserves the originating error so the engine can surface its typed
 * classification (e.g. a {@link PreviewOrgError}'s code/retryable) instead of
 * flattening every org-setup failure to one opaque sentinel.
 *
 * `reason` carries the failing step's human-readable message so the engine has a
 * usable fallback even when the captured `error` is not an `Error` instance
 * (e.g. the deploy step captures the raw deploy-response object) — this keeps the
 * in-panel `reason` from degrading to `"[object Object]"` or a leaked sentinel.
 *
 * `detail` carries the failing step's optional formatted diagnostic chain (a
 * deploy component-failure summary), and `fixable` marks a user-code error an
 * agent can repair — both threaded straight from the step result so the engine
 * can lift them into `PreviewResult`.
 */
export type PreviewSetupOutcome =
  | { ok: true; handle: PreviewSetupHandle }
  | { ok: false; error?: unknown; reason?: string; detail?: string[]; fixable?: boolean };

export class PreviewOrchestrator {
  private readonly orgManager: OrgManager;
  private readonly projectFiles: IProjectFiles;
  private readonly uiService: IUIService;
  private readonly stepRegistry: SetupStepRegistry;
  /** Un-tagged engine-scoped logger; placed on SetupContext so steps can tag it themselves. */
  private readonly rootLogger: ILogger;
  /** This orchestrator's own tagged logger. */
  private readonly logger: ILogger;

  constructor(
    orgManager: OrgManager,
    projectFiles: IProjectFiles,
    uiService: IUIService,
    logger: ILogger,
    hooks?: PreviewHook[]
  ) {
    this.orgManager = orgManager;
    this.projectFiles = projectFiles;
    this.uiService = uiService;
    this.rootLogger = logger;
    this.logger = logger.child('PreviewOrchestrator');
    this.stepRegistry = new SetupStepRegistry(logger);
    this.registerDefaultSteps();
    if (hooks && hooks.length > 0) {
      this.registerHooks(hooks);
    }
  }

  private registerDefaultSteps(): void {
    this.stepRegistry.register(new GetOrCreateOrgStep(this.orgManager));
    this.stepRegistry.register(new DeployMetadataStep());
    this.stepRegistry.register(new AssignPermissionsStep());
  }

  /**
   * Splice host-authored hooks into the step registry at their declared
   * anchor+position. Runs at construction (never per-preview) so the ordering
   * is stable and inspectable via `getStepRegistry()`.
   *
   * Contract:
   *   - Duplicate hook names throw — same collision protection as duplicate
   *     step names, discovered at engine construction rather than at first preview.
   *   - `pre:<step>` hooks run in registration order before the anchor;
   *     `post:<step>` hooks run in registration order after it.
   *   - An anchor that isn't registered logs at info and skips the hook.
   *     Anchor lookup runs once at construction against the steps registered at
   *     that point; a step added to the registry after the engine is built
   *     won't retroactively pick up hooks.
   *   - Multiple hooks anchored to the same phase preserve the caller-supplied
   *     `hooks` array order.
   */
  private registerHooks(hooks: PreviewHook[]): void {
    // Group by (anchor, position), preserving caller-supplied order within a
    // group. Wrapping happens later — once we know the anchor step reference —
    // so `HookSetupStep` can hold a live anchor to gate on its shouldExecute
    // (pre) or its recorded result (post).
    const preByAnchor = new Map<string, PreviewHook[]>();
    const postByAnchor = new Map<string, PreviewHook[]>();
    const seen = new Set<string>();

    for (const hook of hooks) {
      if (seen.has(hook.name)) {
        throw new Error(`Duplicate PreviewHook name: '${hook.name}'`);
      }
      seen.add(hook.name);
      // A pre-hook anchored to `getOrCreateOrg` can never fire: `HookSetupStep`
      // requires a live connection+record in its shouldExecute gate, and
      // getOrCreateOrg is the step that populates them. Warn loudly rather than
      // splicing an unreachable step into the registry — the host has almost
      // certainly meant `post:getOrCreateOrg`.
      if (hook.phase.position === 'pre' && hook.phase.step === 'getOrCreateOrg') {
        this.logger.warn(
          `PreviewHook '${hook.name}' is registered as pre:getOrCreateOrg but a pre-hook requires an ` +
            `already-live connection/record — this hook will never fire. Register it as post:getOrCreateOrg instead.`
        );
        continue;
      }
      const bucket = hook.phase.position === 'pre' ? preByAnchor : postByAnchor;
      const arr = bucket.get(hook.phase.step) ?? [];
      arr.push(hook);
      bucket.set(hook.phase.step, arr);
    }

    // Rebuild the registry with hooks spliced around their anchor steps. Doing
    // this at construction (not per-preview) keeps the registry itself the
    // single source of truth for step ordering — `getStepRegistry()` reflects
    // the exact execution order, so tests and `stopAfter` behave predictably.
    const originalSteps = this.stepRegistry.getSteps();
    this.stepRegistry.clear();

    const remainingPre = new Map(preByAnchor);
    const remainingPost = new Map(postByAnchor);

    for (const step of originalSteps) {
      const pre = remainingPre.get(step.name);
      if (pre) {
        for (const hook of pre) this.stepRegistry.register(new HookSetupStep(hook, step, 'pre'));
        remainingPre.delete(step.name);
      }
      this.stepRegistry.register(step);
      const post = remainingPost.get(step.name);
      if (post) {
        for (const hook of post) this.stepRegistry.register(new HookSetupStep(hook, step, 'post'));
        remainingPost.delete(step.name);
      }
    }

    // Any anchors that didn't match a registered step: log once and drop the
    // hook. Don't throw — treat unknown anchors as configuration warnings so a
    // stale hook registration (e.g. anchored to a step name a host renamed)
    // doesn't wedge every preview.
    for (const anchor of remainingPre.keys()) {
      this.logger.info(`Hook anchor '${anchor}' (pre) is not a registered step; hook(s) will be skipped`);
    }
    for (const anchor of remainingPost.keys()) {
      this.logger.info(`Hook anchor '${anchor}' (post) is not a registered step; hook(s) will be skipped`);
    }
  }

  getStepRegistry(): SetupStepRegistry {
    return this.stepRegistry;
  }

  /**
   * Run the registered setup steps in order, stopping at the first failure.
   *
   * @param assignPermsets Whether to assign permission sets.
   * @param stepConfigs Optional per-step configuration.
   * @param stopAfter Optional step name; when set the pipeline runs the prefix
   *   up to and including that step and skips the rest. If the named step is
   *   itself skipped by its `shouldExecute` (e.g. its precondition already
   *   holds), the boundary still fires — a `stopAfter: 'getOrCreateOrg'` means
   *   "definitely nothing past getOrCreateOrg", not "past getOrCreateOrg only
   *   if it ran". Unknown names throw up-front (typos would otherwise silently
   *   run the whole chain).
   * @returns `{ ok: true, handle }` on success, or `{ ok: false, error?, reason? }`
   *   carrying the failing step's captured error (so the engine can surface a
   *   typed `PreviewOrgError`'s classification) and its message as `reason` (a
   *   human-usable fallback when the error is not an `Error` instance).
  
   */
  async setupPreviewOrg(
    assignPermsets: boolean = false,
    stepConfigs?: StepConfigMap,
    stopAfter?: string
  ): Promise<PreviewSetupOutcome> {
    this.logger.info('Starting preview org setup', { assignPermsets, stopAfter });

    const stagePlanner = new StagePlanner(this.uiService, assignPermsets);

    const context: SetupContext = {
      assignPermsets,
      uiService: this.uiService,
      logger: this.rootLogger,
      storage: this.orgManager.storage,
      projectFiles: this.projectFiles,
      results: new Map(),
      stepConfigs,
      stagePlanner
    };

    const steps = this.stepRegistry.getSteps();
    // Validate stopAfter up-front — a typo would otherwise silently run the
    // full chain (the loop never sees the name, so no boundary fires).
    if (stopAfter && !steps.some(s => s.name === stopAfter)) {
      const registered = steps.map(s => s.name).join(', ');
      throw new Error(`stopAfter='${stopAfter}' does not match any registered setup step. Registered: [${registered}]`);
    }
    this.logger.debug(`Executing ${steps.length} setup steps`);

    for (const step of steps) {
      const shouldExecute = await step.shouldExecute(context);
      if (!shouldExecute) {
        this.logger.debug(`Skipping step: ${step.name}`);
        // Honor `stopAfter` even when the named step is SKIPPED (e.g. its
        // precondition already holds — a reused org makes getOrCreateOrg skip):
        // "stop after this step" means "don't run anything past it", regardless
        // of whether it executed. Checking only after execute() would run the
        // rest of the chain when the boundary step no-ops. `context` already
        // carries what a skip implies (e.g. a live connection/record), so the
        // caller still gets a usable handle below.
        if (stopAfter && step.name === stopAfter) {
          this.logger.info(`Stopping after skipped step '${step.name}' as requested`);
          break;
        }
        continue;
      }

      this.logger.info(`Executing step: ${step.name}`);

      const result = await step.execute(context);
      context.results.set(step.name, result);

      if (!result.success) {
        this.logger.error(`Step '${step.name}' failed: ${result.message}`);
        // Carry the captured error out so the engine can read a typed
        // PreviewOrgError's code/retryable rather than a flat sentinel; carry the
        // step's message as `reason` so the engine has a usable fallback when the
        // captured error is not an Error (e.g. a raw deploy-response object).
        // `detail`/`fixable` ride along so a deploy failure's component summary
        // and agent-repairable flag reach the engine unchanged.
        return {
          ok: false,
          error: result.error,
          reason: result.message,
          detail: result.detail,
          fixable: result.fixable
        };
      }

      this.logger.info(`Step '${step.name}' completed successfully`);

      if (stopAfter && step.name === stopAfter) {
        this.logger.info(`Stopping after step '${step.name}' as requested`);
        break;
      }
    }

    if (!context.connection || !context.record) {
      this.logger.error('Setup completed without a connection or record');
      // Carry a human-usable reason even on this safety-net path: a step-less
      // failure here would otherwise let the engine fall back to the
      // 'org-setup-failed' sentinel, breaking the "reason is always usable"
      // contract on the one branch that doesn't originate from a step message.
      return { ok: false, reason: 'Preview setup did not produce a usable org connection' };
    }

    this.logger.info('Preview org setup completed successfully');
    return { ok: true, handle: { connection: context.connection, record: context.record, stagePlanner } };
  }
}
