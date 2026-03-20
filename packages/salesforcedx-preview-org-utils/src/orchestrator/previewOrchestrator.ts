import { Org } from '@salesforce/core';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { OrgManager } from '../orgManager/orgManager';
import { SetupStepRegistry } from './setupStepRegistry';
import { SetupContext } from './contracts/setupContext';
import { StepConfigMap } from './contracts/setupStepConfig';
import { GetOrCreateOrgStep } from './steps/getOrCreateOrg';
import { DeployMetadataStep } from './steps/deployMetadata';
import { AssignPermissionsStep } from './steps/assignPermissions';

export class PreviewOrchestrator {
  private readonly uiService: UIService;
  private readonly orgManager: OrgManager;
  private readonly stepRegistry: SetupStepRegistry;
  private readonly logger: Logger = new Logger('PreviewOrchestrator');

  constructor(uiService: UIService, orgManager: OrgManager) {
    this.uiService = uiService;
    this.orgManager = orgManager;
    this.stepRegistry = new SetupStepRegistry();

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
   * Setup a preview org by executing all registered setup steps
   * @param projectSourcePath - Path to the project source directory
   * @param assignPermsets - Whether to assign permission sets
   * @param stepConfigs - Optional configuration for individual steps
   * @returns The configured org or undefined if setup failed
   */
  async setupPreviewOrg(
    projectSourcePath: string,
    assignPermsets: boolean = false,
    stepConfigs?: StepConfigMap
  ): Promise<Org | undefined> {
    this.logger.info('Starting preview org setup', { projectSourcePath, assignPermsets });

    // Temporarily disable TLS verification for preview org operations
    // Preview orgs use non-standard hostnames that don't match SSL certificates
    // const originalTlsSetting = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    // process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

    try {
      // Create setup context
      const context: SetupContext = {
        projectSourcePath,
        assignPermsets,
        uiService: this.uiService,
        results: new Map(),
        stepConfigs
      };

      // Execute all registered steps
      const steps = this.stepRegistry.getSteps();
      this.logger.debug(`Executing ${steps.length} setup steps`);

      for (const step of steps) {
        // Check if step should execute (await in case it's async)
        const shouldExecute = await step.shouldExecute(context);
        if (!shouldExecute) {
          this.logger.debug(`Skipping step: ${step.name}`);
          continue;
        }

        this.logger.info(`Executing step: ${step.name}`);

        // Execute the step
        const result = await step.execute(context);
        context.results.set(step.name, result);

        // Stop execution if step failed
        if (!result.success) {
          this.logger.error(`Step '${step.name}' failed: ${result.message}`);
          return undefined;
        }

        this.logger.info(`Step '${step.name}' completed successfully`);
      }

      this.logger.info('Preview org setup completed successfully');
      return context.org;
    } finally {
      // Restore original TLS setting
      // if (originalTlsSetting === undefined) {
      //   delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      // } else {
      //   process.env.NODE_TLS_REJECT_UNAUTHORIZED = originalTlsSetting;
      // }
    }
  }
}
