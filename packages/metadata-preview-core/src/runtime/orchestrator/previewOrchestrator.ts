import { Org } from '@salesforce/core';
import { IPlatformContext, OrgUtils } from '../../sdk';
import { OrgManager } from '../orgManager/orgManager';
import { OrgUtilsImpl } from '../utils/orgUtilsImpl';
import { SetupStepRegistry } from './setupStepRegistry';
import { SetupContext } from './contracts/setupContext';
import { StepConfigMap } from './contracts/setupStepConfig';
import { GetOrCreateOrgStep } from './steps/getOrCreateOrg';
import { DeployMetadataStep } from './steps/deployMetadata';
import { AssignPermissionsStep } from './steps/assignPermissions';

export class PreviewOrchestrator {
  private readonly platform: IPlatformContext;
  private readonly orgManager: OrgManager;
  private readonly stepRegistry: SetupStepRegistry;

  constructor(platform: IPlatformContext, orgManager: OrgManager) {
    this.platform = platform;
    this.orgManager = orgManager;
    this.stepRegistry = new SetupStepRegistry(platform.logger);

    this.registerDefaultSteps();
  }

  private registerDefaultSteps(): void {
    this.stepRegistry.register(new GetOrCreateOrgStep(this.orgManager, this.platform.logger));
    this.stepRegistry.register(new DeployMetadataStep(this.platform.logger));
    this.stepRegistry.register(new AssignPermissionsStep(this.platform.logger));
  }

  getStepRegistry(): SetupStepRegistry {
    return this.stepRegistry;
  }

  async setupPreviewOrg(
    sourceOrg: Org,
    projectSourcePath: string,
    assignPermsets: boolean = false,
    stepConfigs?: StepConfigMap
  ): Promise<OrgUtils | undefined> {
    const logger = this.platform.logger;

    const context: SetupContext = {
      org: sourceOrg,
      projectSourcePath,
      assignPermsets,
      platform: this.platform,
      results: new Map(),
      stepConfigs
    };

    try {
      const steps = this.stepRegistry.getSteps();

      for (const step of steps) {
        const shouldExecute = await step.shouldExecute(context);

        if (!shouldExecute) {
          continue;
        }

        logger.info(`Executing step: ${step.name}`);
        const result = await step.execute(context);
        context.results.set(step.name, result);

        if (!result.success) {
          logger.error(`Step '${step.name}' failed: ${result.message}`);
          return undefined;
        }

        logger.info(`Step '${step.name}' completed`);
      }

      if (!context.org) {
        logger.error('Preview org not found in context');
        return undefined;
      }

      logger.info('Preview org setup completed');
      return new OrgUtilsImpl(context.org);
    } catch (error) {
      logger.error('Preview org setup failed', error instanceof Error ? error : undefined);
      return undefined;
    } finally {
      context.results.clear();
    }
  }
}
