import { Connection } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { ITelemetry, NoOpTelemetry, TelemetryProperties } from '../../sdk/telemetry';
import { CoreTelemetryEvent, bucketComponentScale } from '../../sdk/telemetryEvents';
import { PreviewOrgRecord } from '../../sdk/previewStorage';
import { IProjectFiles } from '../../sdk/projectFiles';
import { OrgManager } from '../orgManager/orgManager';
import { SetupStepRegistry } from './setupStepRegistry';
import { SetupContext, SetupStepResult, isStepOutcome } from './contracts/setupContext';
import { StepConfigMap } from './contracts/setupStepConfig';
import { StepName } from './steps/stepNameEnum';
import { GetOrCreateOrgStep } from './steps/getOrCreateOrg';
import { DeployMetadataStep } from './steps/deployMetadata';
import { AssignPermissionsStep } from './steps/assignPermissions';
import { SeedDataStep } from './steps/seedData';
import { StagePlanner } from './stagePlanner';
import { messageOf } from '../utils/utils';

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
   * "Finishing up and logging you in" stage through it after setup succeeds.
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
 * can lift them into `PreviewResult`. `sourceOrgId` / `orgId` ride along so the
 * engine can stamp the failed run's non-personal org IDs onto telemetry.
 */
export type PreviewSetupOutcome =
  | { ok: true; handle: PreviewSetupHandle }
  | {
      ok: false;
      error?: unknown;
      reason?: string;
      detail?: string[];
      fixable?: boolean;
      sourceOrgId?: string;
      orgId?: string;
    };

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
   * Telemetry sink for low-cardinality per-step timing / deploy-scale events.
   * Optional at construction (defaults to {@link NoOpTelemetry}) so existing
   * callers and tests need no change; best-effort by contract (never throws).
   */
  private readonly telemetry: ITelemetry;

  constructor(
    orgManager: OrgManager,
    projectFiles: IProjectFiles,
    uiService: IUIService,
    logger: ILogger,
    telemetry: ITelemetry = new NoOpTelemetry()
  ) {
    this.orgManager = orgManager;
    this.projectFiles = projectFiles;
    this.uiService = uiService;
    this.rootLogger = logger;
    this.logger = logger.child('PreviewOrchestrator');
    this.telemetry = telemetry;
    this.stepRegistry = new SetupStepRegistry(logger);
    this.registerDefaultSteps();
  }

  /**
   * Resolve the deploy's total component count for the deploy-scale bucket.
   *
   * Prefers the server's authoritative tally (`response.numberComponentsTotal`),
   * which rides on `data.deployResult` on success and on the raw `error` on a
   * deploy-responded failure. Falls back to the count the deploy step captured
   * BEFORE the round-trip (`context.deployComponentCount`) so a no-response
   * failure — timeout / transport / auth, which carries no DeployResult — still
   * reports a bucket (the failures a size signal is most useful for). Returns
   * `undefined` when neither yields a positive total (so nothing is emitted).
   *
   * The `deployResult` cast is a read-only structural probe for one optional
   * numeric field, deliberately spanning both the success (`data.deployResult`)
   * and failure (`error`) shapes; a non-deploy error (e.g. a `PreviewOrgError`)
   * has no `.response` and simply reads as `undefined`.
   */
  private readDeployComponentTotal(result: SetupStepResult, context: SetupContext): number | undefined {
    const deployResult = (result.data?.deployResult ?? result.error) as
      | { response?: { numberComponentsTotal?: number } }
      | undefined;
    const serverTotal = deployResult?.response?.numberComponentsTotal;
    const total = typeof serverTotal === 'number' && serverTotal > 0 ? serverTotal : context.deployComponentCount;
    return typeof total === 'number' && total > 0 ? total : undefined;
  }

  /**
   * The run's org identifiers, each included only when known. `sourceOrgId`
   * prefers the persisted record but falls back to the id the org step captured
   * before provisioning, so a PRE-org failure still carries it; `orgId` exists
   * only once a record does. Non-personal 18-char org IDs, for support triage.
   */
  private orgIds(context: SetupContext): { sourceOrgId?: string; orgId?: string } {
    const sourceOrgId = context.record?.sourceOrgId ?? context.sourceOrgId;
    const orgId = context.record?.orgId;
    return { ...(sourceOrgId ? { sourceOrgId } : {}), ...(orgId ? { orgId } : {}) };
  }

  private registerDefaultSteps(): void {
    this.stepRegistry.register(new GetOrCreateOrgStep(this.orgManager));
    this.stepRegistry.register(new DeployMetadataStep());
    this.stepRegistry.register(new AssignPermissionsStep());
    this.stepRegistry.register(new SeedDataStep());
  }

  getStepRegistry(): SetupStepRegistry {
    return this.stepRegistry;
  }

  /**
   * Run the registered setup steps in order, stopping at the first failure.
   *
   * @param assignPermsets Whether to assign permission sets.
   * @param stepConfigs Optional per-step configuration.

   * @param stopAfter Optional step name to stop after (inclusive). Lets a caller
   *   run only a prefix of the chain — e.g. `stopAfter: StepName.GetOrCreateOrg` to
   *   provision/reuse an org without deploying. Steps past it are not executed.
   *   When omitted, the full chain runs (the atomic `preview()` behavior).
  * @returns `{ ok: true, handle }` on success, or `{ ok: false, error?, reason? }`
   *   carrying the failing step's captured error (so the engine can surface a
   *   typed `PreviewOrgError`'s classification) and its message as `reason` (a
   *   human-usable fallback when the error is not an `Error` instance).
  
   */
  async setupPreviewOrg(
    assignPermsets: boolean = false,
    stepConfigs?: StepConfigMap,
    stopAfter?: StepName
  ): Promise<PreviewSetupOutcome> {
    this.logger.info('Starting preview org setup', { assignPermsets, stopAfter });

    // Validate `stopAfter` against registered step names to turn a silent no-op
    // into a loud error: step names are runtime-registry-driven with no
    // compile-time linkage, so a typo or renamed/disabled step would otherwise
    // run the full chain without surfacing the bad parameter.
    if (stopAfter) {
      const validStepNames = this.stepRegistry.getSteps().map(s => s.name);
      if (!validStepNames.includes(stopAfter)) {
        throw new Error(`Invalid stopAfter step '${stopAfter}'. Valid steps: ${validStepNames.join(', ')}`);
      }
    }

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

      const stepStartedAt = Date.now();
      const result = await step.execute(context);
      const stepDurationMs = Date.now() - stepStartedAt;
      context.results.set(step.name, result);

      // Per-step timing (one event per EXECUTED step). Privacy: a fixed
      // step-name enum, a fixed success/failed enum, a duration number, and the
      // run's non-personal org IDs — never file names, paths, or content.
      // `status` is derived from `result.success` (NOT from a thrown error):
      // steps catch-and-return their failures, so a failed step would otherwise
      // look successful. Org IDs are computed once and reused for the deploy-scale
      // event and the failure return below.
      const orgIds = this.orgIds(context);
      const status = result.success ? 'success' : 'failed';
      // `outcome` (the step's own finer result, success/partial/failed/skipped) is
      // resolved here so the orchestrator stays step-agnostic, but it is
      // intentionally NOT emitted yet. Telemetry wiring (e.g. adding `outcome` to
      // preview.setupStep) lands in a follow-up.
      const outcome = isStepOutcome(result.telemetry?.outcome) ? result.telemetry.outcome : status;
      this.logger.debug(`Step ${step.name} finished: status=${status} outcome=${outcome}`);
      const stepProperties: TelemetryProperties = {
        step: step.name,
        status,
        ...orgIds
      };
      // Create-vs-reuse: the org step reports whether an existing warm org was
      // reused (near-instant) or a fresh one was created (the slow provisioning
      // path). A boolean string only — never an org id, url, or username.
      if (typeof result.data?.outcome === 'string') {
        stepProperties.outcome = result.data.outcome;
        if (typeof result.data.succeeded === 'number') stepProperties.succeeded = String(result.data.succeeded);
        if (typeof result.data.failed === 'number') stepProperties.failed = String(result.data.failed);
      }
      if (step.name === StepName.GetOrCreateOrg && typeof result.data?.isReuse === 'boolean') {
        stepProperties.reused = String(result.data.isReuse);
      }
      // Attempt number of the org step's successful try. Its duration includes
      // the retry backoff, so `attempt` > 1 marks runs to exclude from reuse/create
      // latency. A small integer string only.
      if (
        step.name === StepName.GetOrCreateOrg &&
        typeof result.data?.attempt === 'number' &&
        Number.isInteger(result.data.attempt)
      ) {
        stepProperties.attempt = String(result.data.attempt);
      }

      // Emit best-effort: a host-supplied `ITelemetry` MUST NOT throw (documented
      // contract), but wrap the emissions so even a misbehaving third-party host
      // can never abort a preview between here and the failure return below.
      try {
        this.telemetry.sendEvent(CoreTelemetryEvent.SetupStep, stepProperties, { durationMs: stepDurationMs });

        // Deploy scale: a coarse, non-fingerprinting size bucket for the deploy's
        // total component count. Emitted whether the deploy succeeded or failed,
        // and — via the count captured at deploy-start — even on a no-response
        // failure that returns no DeployResult.
        if (step.name === StepName.DeployMetadata) {
          const total = this.readDeployComponentTotal(result, context);
          const scaleBucket = total !== undefined ? bucketComponentScale(total) : undefined;
          if (scaleBucket) {
            this.telemetry.sendEvent(CoreTelemetryEvent.DeployScale, { scaleBucket, ...orgIds });
          }
        }
      } catch (telemetryError) {
        this.logger.debug(`Telemetry emission failed (ignored, best-effort): ${messageOf(telemetryError)}`);
      }

      if (!result.success) {
        this.logger.error(`Step '${step.name}' failed: ${result.message}`);
        // Carry the captured error out so the engine can read a typed
        // PreviewOrgError's code/retryable rather than a flat sentinel; carry the
        // step's message as `reason` so the engine has a usable fallback when the
        // captured error is not an Error (e.g. a raw deploy-response object).
        // `detail`/`fixable` and the run's org IDs ride along so a deploy
        // failure's component summary, agent-repairable flag, and non-personal
        // org IDs reach the engine unchanged.
        return {
          ok: false,
          error: result.error,
          reason: result.message,
          detail: result.detail,
          fixable: result.fixable,
          ...orgIds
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
