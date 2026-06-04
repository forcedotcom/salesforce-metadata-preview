import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { deployMetadata } from './deployMetadata';

/**
 * Setup step that deploys metadata to the preview org.
 *
 * Phase 4c: reads `isDeploymentDone` from `context.record` instead of
 * `PreviewOrgConfig`; on success, updates the record and persists the new
 * value through `context.storage.save()`.
 */
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = 'deployMetadata';

  constructor(config?: DeployMetadataConfig) {
    super('DeployMetadataStep', config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
    // Only execute if we have a connection + record
    if (!context.connection || !context.record) {
      return false;
    }

    if (context.record.isDeploymentDone === true) {
      this.log(context).info('Skipping deployment - already completed for this org');
      return false;
    }

    return true;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    const log = this.log(context);

    // Validate connection + record exist
    const validationError = this.requireConnection(context);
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

    log.info('Deploying metadata', { config });

    // Get timeout from step config or instance config
    const stepConfig = this.getStepConfig(context);
    const timeout = stepConfig?.timeout ?? this.config.timeout;

    const sourcePaths = await context.projectFiles.getSourcePaths();

    const deployResult = await context.uiService.withProgress('Deploying metadata to org...', async () =>
      deployMetadata(context.connection!, sourcePaths, context.logger, timeout, context.record!.username)
    );

    const isSuccess = deployResult?.response?.success ?? false;

    if (!isSuccess) {
      context.uiService.showError('Deployment failed. Preview will not be opened.');
      return this.createFailureResult('Deployment failed', deployResult);
    }

    log.info('Deployment successful');
    return this.createSuccessResult('Metadata deployed successfully', { deployResult });
  }

  /**
   * Update the persisted record after a successful deployment.
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    if (!result.success || !context.record) {
      return;
    }

    try {
      const updated = { ...context.record, isDeploymentDone: true };
      await context.storage.save(updated);
      // Keep the in-memory record in sync so subsequent steps see the new flag.
      context.record = updated;
      this.log(context).debug('Updated deployment status in storage');
    } catch (err) {
      this.log(context).warn('Failed to update deployment status in storage', err);
    }
  }
}
