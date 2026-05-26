import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { deployMetadata, DeployProgressCallback } from './deployMetadata';
import { ILogger } from '../../../../sdk';

/**
 * Setup step that deploys metadata to the preview org
 */
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = 'deployMetadata';

  constructor(logger: ILogger, config?: DeployMetadataConfig) {
    super(logger, config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
    if (!context.org) {
      return false;
    }

    try {
      const orgId = context.org.getOrgId();
      const metadata = await context.platform.previewOrgStore.get(orgId);

      if (metadata?.isDeploymentDone === true && metadata?.isDirty !== true) {
        this.logger.info('Skipping deployment - already completed');
        return false;
      }

      return true;
    } catch (err) {
      this.logger.warn('Could not read deployment status, will proceed with deployment');
      return true;
    }
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    const validationError = this.requireOrg(context);
    if (validationError) {
      this.logger.error('Org validation failed');
      return validationError;
    }

    this.logger.info('Deploying metadata');

    const stepConfig = this.getStepConfig(context);
    const timeout = stepConfig?.timeout ?? this.config.timeout;
    const ui = context.platform.ui;

    // Create progress callback if uiService supports it
    const onProgress: DeployProgressCallback | undefined = (ui as any).updateDeploymentProgress
      ? (current: number, total: number, status: string) => {
          (ui as any).updateDeploymentProgress(current, total, status);
        }
      : undefined;

    const deployResult = await ui.withProgress('Deploying metadata to org...', async () =>
      deployMetadata(
        context.org!,
        context.projectSourcePath,
        context.platform.fileSystem,
        this.logger,
        timeout,
        onProgress
      )
    );

    const isSuccess = deployResult?.response?.success ?? false;

    if (!isSuccess) {
      ui.showError('Deployment failed. Preview will not be opened.');
      return this.createFailureResult('Deployment failed', deployResult);
    }

    this.logger.info('Deployment successful');
    return this.createSuccessResult('Metadata deployed successfully', { deployResult });
  }

  /**
   * Update preview org metadata after successful deployment
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    if (!result.success || !context.org) {
      return;
    }

    try {
      const orgId = context.org.getOrgId();
      const existingMetadata = await context.platform.previewOrgStore.get(orgId);

      await context.platform.previewOrgStore.save(orgId, {
        ...existingMetadata,
        isDeploymentDone: true,
        isDirty: false
      });
    } catch (err) {
      this.logger.warn('Failed to update deployment status', {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
}
