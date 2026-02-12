import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { StepEventEmitter } from '../../events/stepEventEmitter';
import { deployMetadata } from './deployMetadata';

/**
 * Setup step that deploys metadata to the preview org
 */
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = 'deployMetadata';

  constructor(eventEmitter?: StepEventEmitter, config?: DeployMetadataConfig) {
    super('DeployMetadataStep', eventEmitter, config);
  }

  shouldExecute(context: SetupContext): boolean {
    // Only execute if we have an org
    // Check PreviewOrgConfig and if isDeploymentDone is false, then proceed
    return !!context.org;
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

    const deployResult = await context.uiService.withProgress('Deploying metadata to org...', async () =>
      deployMetadata(context.org!, context.projectSourcePath)
    );

    const isSuccess = deployResult?.response?.success ?? false;

    if (!isSuccess) {
      context.uiService.showError('Deployment failed. Preview will not be opened.');
      return this.createFailureResult('Deployment failed', deployResult);
    }

    this.logger.info('Deployment successful');
    return this.createSuccessResult('Metadata deployed successfully', { deployResult });
  }
}
