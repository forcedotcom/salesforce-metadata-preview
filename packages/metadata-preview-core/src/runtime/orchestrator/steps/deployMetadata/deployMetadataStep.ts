import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { deployMetadata } from './deployMetadata';

/**
 * Setup step that deploys the project's metadata to the preview org. Skips when
 * the record is already marked `isDeploymentDone`, and persists that flag on
 * success.
 */
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = 'deployMetadata';

  constructor(config?: DeployMetadataConfig) {
    super('DeployMetadataStep', config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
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

    const validationError = this.requireConnection(context);
    if (validationError) return validationError;

    // Deploy only reaches doExecute when shouldExecute was true, so the stage is
    // naturally gated — it's absent from the plan for an already-deployed org.
    context.stagePlanner?.reportDeploy();

    const config = this.mergeConfig<DeployMetadataConfig>(
      {
        skipIfNoChanges: true,
        ignoreWarnings: false,
        testLevel: 'NoTestRun'
      },
      context
    );

    log.info('Deploying metadata', { config });

    const stepConfig = this.getStepConfig(context);
    const timeout = stepConfig?.timeout ?? this.config.timeout;

    const sourcePaths = await context.projectFiles.getSourcePaths();

    const deployResult = await context.uiService.withProgress('Deploying metadata to org...', async () =>
      deployMetadata(context.connection!, sourcePaths, context.logger, timeout, context.record!.username)
    );

    const isSuccess = deployResult?.response?.success ?? false;

    if (!isSuccess) {
      // Log and return the failure result carrying the human-usable message; the
      // engine surfaces it once (gated on the host's rendersPreviewFailures). The
      // raw deploy-response object rides along as `error` for diagnostics, but
      // `message` (not the object) becomes the surfaced `reason`.
      log.error('Deployment failed. Preview will not be opened.', { deployResult });
      return this.createFailureResult('Deployment failed. Preview will not be opened.', deployResult);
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
      // Keep the in-memory record in sync so later steps see the new flag.
      context.record = updated;
      this.log(context).debug('Updated deployment status in storage');
    } catch (err) {
      this.log(context).warn('Failed to update deployment status in storage', err);
    }
  }
}
