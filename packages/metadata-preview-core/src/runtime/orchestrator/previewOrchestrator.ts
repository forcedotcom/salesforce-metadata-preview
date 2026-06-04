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

/**
 * Handle returned by `setupPreviewOrg`: the connection to the prepared
 * preview org plus the underlying record. Engine threads it into the plugin
 * pipeline (`OrgUtilsImpl`, `getMetadataUIURL`, etc.).
 */
export interface PreviewSetupHandle {
  connection: Connection;
  record: PreviewOrgRecord;
}

/**
 * Outcome of `setupPreviewOrg`: either a usable handle, or a failure that
 * preserves the originating error so the engine can surface its typed
 * classification (e.g. a {@link PreviewOrgError}'s code/retryable) instead of
 * flattening every org-setup failure to one opaque sentinel.
 */
export type PreviewSetupOutcome = { ok: true; handle: PreviewSetupHandle } | { ok: false; error?: unknown };

export class PreviewOrchestrator {
  private readonly orgManager: OrgManager;
  private readonly projectFiles: IProjectFiles;
  private readonly uiService: IUIService;
  private readonly stepRegistry: SetupStepRegistry;
  /** Un-tagged engine-scoped logger; placed on SetupContext so steps can tag it themselves. */
  private readonly rootLogger: ILogger;
  /** This orchestrator's own tagged logger. */
  private readonly logger: ILogger;

  constructor(orgManager: OrgManager, projectFiles: IProjectFiles, uiService: IUIService, logger: ILogger) {
    this.orgManager = orgManager;
    this.projectFiles = projectFiles;
    this.uiService = uiService;
    this.rootLogger = logger;
    this.logger = logger.child('PreviewOrchestrator');
    this.stepRegistry = new SetupStepRegistry(logger);

    // Register default setup steps
    this.registerDefaultSteps();
  }

  /**
   * Register the default setup steps
   */
  private registerDefaultSteps(): void {
    this.stepRegistry.register(new GetOrCreateOrgStep(this.orgManager));
    this.stepRegistry.register(new DeployMetadataStep());
    this.stepRegistry.register(new AssignPermissionsStep());
  }

  /**
   * Get the step registry for custom step management
   */
  getStepRegistry(): SetupStepRegistry {
    return this.stepRegistry;
  }

  /**
   * Setup a preview org by executing all registered setup steps.
   *
   * Phase 4c: takes the source `Connection` (set on context for steps that
   * need source-org access) and `assignPermsets` flag. The project source
   * path now flows through `context.projectFiles`.
   *
   * @param assignPermsets Whether to assign permission sets
   * @param stepConfigs Optional configuration for individual steps
   * @returns A {@link PreviewSetupOutcome}: `{ ok: true, handle }` on success,
   *   or `{ ok: false, error }` carrying the failing step's captured error (so
   *   the engine can surface a typed `PreviewOrgError`'s classification).
   */
  async setupPreviewOrg(assignPermsets: boolean = false, stepConfigs?: StepConfigMap): Promise<PreviewSetupOutcome> {
    this.logger.info('Starting preview org setup', { assignPermsets });

    const context: SetupContext = {
      assignPermsets,
      uiService: this.uiService,
      logger: this.rootLogger,
      storage: this.orgManager.storage,
      projectFiles: this.projectFiles,
      results: new Map(),
      stepConfigs
    };

    const steps = this.stepRegistry.getSteps();
    this.logger.debug(`Executing ${steps.length} setup steps`);

    for (const step of steps) {
      const shouldExecute = await step.shouldExecute(context);
      if (!shouldExecute) {
        this.logger.debug(`Skipping step: ${step.name}`);
        continue;
      }

      this.logger.info(`Executing step: ${step.name}`);

      const result = await step.execute(context);
      context.results.set(step.name, result);

      if (!result.success) {
        this.logger.error(`Step '${step.name}' failed: ${result.message}`);
        // Preserve the step's captured error (BaseSetupStep.handleError stores
        // the original throw on result.error) so the engine can read a typed
        // PreviewOrgError's code/retryable rather than a flat sentinel.
        return { ok: false, error: result.error };
      }

      this.logger.info(`Step '${step.name}' completed successfully`);
    }

    if (!context.connection || !context.record) {
      this.logger.error('Setup completed without a connection or record');
      return { ok: false };
    }

    this.logger.info('Preview org setup completed successfully');
    return { ok: true, handle: { connection: context.connection, record: context.record } };
  }
}
