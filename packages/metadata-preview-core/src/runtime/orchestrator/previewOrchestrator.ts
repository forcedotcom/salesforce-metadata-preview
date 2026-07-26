import { Connection } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { PreviewOrgRecord } from '../../sdk/previewStorage';
import { PreviewStage } from '../../sdk/previewResult';
import { IProjectFiles } from '../../sdk/projectFiles';
import { OrgManager } from '../orgManager/orgManager';
import { SetupStepRegistry } from './setupStepRegistry';
import { SetupContext } from './contracts/setupContext';
import { StepConfigMap } from './contracts/setupStepConfig';
import { GetOrCreateOrgStep } from './steps/getOrCreateOrg';
import { DeployMetadataStep } from './steps/deployMetadata';
import { AssignPermissionsStep } from './steps/assignPermissions';
import { StagePlanner } from './stagePlanner';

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
  | { ok: false; error?: unknown; reason?: string; detail?: string; fixable?: boolean };

export class PreviewOrchestrator {
  private readonly orgManager: OrgManager;
  private readonly projectFiles: IProjectFiles;
  private readonly uiService: IUIService;
  private readonly stepRegistry: SetupStepRegistry;
  /** Un-tagged engine-scoped logger; placed on SetupContext so steps can tag it themselves. */
  private readonly rootLogger: ILogger;
  /** This orchestrator's own tagged logger. */
  private readonly logger: ILogger;
  /**
   * Maps a public {@link PreviewStage} stop-point to the internal step `name` to
   * stop after (inclusive), or `undefined` to run the full chain. This is the
   * single translation between the facade's stage vocabulary and the step
   * registry's execution vocabulary. It is built in `registerDefaultSteps()`
   * from the SAME step instances that get registered — reading each boundary
   * step's own `name` — so the name lives in exactly one place (the step's
   * `readonly name`) and the map can never drift from it:
   *  - `Provision` stops after get-or-create (no deploy);
   *  - `Deploy` runs through deploy + permsets (the last setup step);
   *  - `Launch` runs everything — the URL mint that follows is the engine's job,
   *    not a setup step, so no boundary is needed.
   */
  private readonly stageBoundary: Record<PreviewStage, string | undefined>;

  constructor(orgManager: OrgManager, projectFiles: IProjectFiles, uiService: IUIService, logger: ILogger) {
    this.orgManager = orgManager;
    this.projectFiles = projectFiles;
    this.uiService = uiService;
    this.rootLogger = logger;
    this.logger = logger.child('PreviewOrchestrator');
    this.stepRegistry = new SetupStepRegistry(logger);
    this.stageBoundary = this.registerDefaultSteps();
  }

  /**
   * Register the default setup steps and derive the {@link stageBoundary} from
   * the very instances being registered, so a stage maps to a step's actual
   * `name` (not a duplicated literal). Returns the boundary map for the
   * constructor to hold.
   */
  private registerDefaultSteps(): Record<PreviewStage, string | undefined> {
    const getOrCreateOrg = new GetOrCreateOrgStep(this.orgManager);
    const assignPermissions = new AssignPermissionsStep();
    this.stepRegistry.register(getOrCreateOrg);
    this.stepRegistry.register(new DeployMetadataStep());
    this.stepRegistry.register(assignPermissions);

    return {
      [PreviewStage.Provision]: getOrCreateOrg.name,
      [PreviewStage.Deploy]: assignPermissions.name,
      [PreviewStage.Launch]: undefined
    };
  }

  getStepRegistry(): SetupStepRegistry {
    return this.stepRegistry;
  }

  /**
   * Run the registered setup steps in order, stopping at the first failure.
   *
   * @param assignPermsets Whether to assign permission sets.
   * @param stepConfigs Optional per-step configuration.
   * @param stopAt How far to run, as a public {@link PreviewStage}. Mapped to the
   *   step to stop after (inclusive) via {@link stageBoundary}: `Provision`
   *   stops after get-or-create (no deploy); `Deploy` runs through deploy +
   *   permsets; `Launch` (the default) runs the full chain. Steps past the
   *   boundary are not executed.
   * @returns `{ ok: true, handle }` on success, or `{ ok: false, error?, reason? }`
   *   carrying the failing step's captured error (so the engine can surface a
   *   typed `PreviewOrgError`'s classification) and its message as `reason` (a
   *   human-usable fallback when the error is not an `Error` instance).
   */
  async setupPreviewOrg(
    assignPermsets: boolean = false,
    stepConfigs?: StepConfigMap,
    stopAt: PreviewStage = PreviewStage.Launch
  ): Promise<PreviewSetupOutcome> {
    const stopAfter = this.stageBoundary[stopAt];
    this.logger.info('Starting preview org setup', { assignPermsets, stopAt, stopAfter });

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
