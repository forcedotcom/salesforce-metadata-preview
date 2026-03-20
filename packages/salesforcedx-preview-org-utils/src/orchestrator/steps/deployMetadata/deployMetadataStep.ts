import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { PreviewOrgConfig } from '../../../config/previewOrgConfig';
import { deployMetadata } from './deployMetadata';

/**
 * Setup step that deploys metadata to the preview org
 */
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = 'deployMetadata';

  constructor(config?: DeployMetadataConfig) {
    super('DeployMetadataStep', config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
    // Only execute if we have an org
    if (!context.org) {
      return false;
    }

    // Check if deployment is already done
    try {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(context.org.getOrgId()));
      const isDeploymentDone = config.get('isDeploymentDone');

      if (isDeploymentDone === true) {
        this.logger.info('Skipping deployment - already completed for this org');
        return false;
      }
    } catch (err) {
      // If config doesn't exist or can't be read, proceed with deployment
      this.logger.debug('Could not read deployment status from config, will proceed with deployment', err);
    }

    return true;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    // Validate org exists
    const validationError = this.requireOrg(context);
    if (validationError) return validationError;

    // Merge config from context
    const config = this.mergeConfig<DeployMetadataConfig>(
      {
        skipIfNoChanges: true,
        ignoreWarnings: false,
        testLevel: 'NoTestRun'
      },
      context
    );

    this.logger.info('Deploying metadata', {
      projectSourcePath: context.projectSourcePath,
      config
    });

    // Get timeout from step config or instance config
    const stepConfig = this.getStepConfig(context);
    const timeout = stepConfig?.timeout ?? this.config.timeout;

    const deployResult = await context.uiService.withProgress('Deploying metadata to org...', async () =>
      deployMetadata(context.org!, context.projectSourcePath, timeout)
    );

    const isSuccess = deployResult?.response?.success ?? false;

    if (!isSuccess) {
      context.uiService.showError('Deployment failed. Preview will not be opened.');
      return this.createFailureResult('Deployment failed', deployResult);
    }

    this.logger.info('Deployment successful');
    return this.createSuccessResult('Metadata deployed successfully', { deployResult });
  }

  /**
   * Update PreviewOrgConfig after successful deployment
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    // Only update config if deployment was successful
    if (!result.success || !context.org) {
      return;
    }

    try {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(context.org.getOrgId()));
      config.set('isDeploymentDone', true);
      await config.write();
      this.logger.debug('Updated deployment status in config');
    } catch (err) {
      this.logger.warn('Failed to update deployment status in config', err);
    }
  }
}
