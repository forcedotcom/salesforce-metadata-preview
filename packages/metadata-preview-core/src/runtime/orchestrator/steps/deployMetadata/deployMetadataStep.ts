import { DeployResult } from '@salesforce/source-deploy-retrieve';
import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { deployMetadata } from './deployMetadata';

/**
 * Aggregate component-level failure messages from an SDR DeployResult into
 * human-readable strings of the form `"FullName (Type): <message>"`.
 *
 * Prefers SDR's normalized `getFileResponses()` view (REST/SOAP-agnostic; each
 * failure carries `{ fullName, type, state:'Failed', error }`); falls back to
 * the raw `response.details.componentFailures` shape when that accessor is
 * unavailable. Returns `[]` when there are no component-level failures — so a
 * caller can cleanly distinguish "no component detail" from real failures.
 */
export function extractComponentErrors(deployResult: DeployResult | undefined): string[] {
  if (!deployResult) return [];
  try {
    const fileResponses = typeof deployResult.getFileResponses === 'function' ? deployResult.getFileResponses() : [];
    const fromFiles = (fileResponses ?? [])
      .filter(f => f && (f as { error?: string }).error)
      .map(f => {
        const r = f as { fullName: string; type: string; error?: string };
        return `${r.fullName} (${r.type}): ${r.error}`;
      });
    if (fromFiles.length > 0) return fromFiles;
  } catch {
    // fall through to the raw componentFailures shape
  }
  const raw = deployResult?.response?.details?.componentFailures;
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return arr.map(
    c =>
      `${c.fullName || c.componentType || '?'} (${c.componentType || '?'}): ${
        c.problem || c.problemType || 'unknown error'
      }`
  );
}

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
     
      // Extract readable component-level failures instead of letting the raw
      // DeployResult stringify to `[object Object]` downstream (W-22246922).
      const componentErrors = extractComponentErrors(deployResult);
      const topLevel = deployResult?.response?.errorMessage;
      const reason = componentErrors.length > 0 ? componentErrors.join('\n') : topLevel || 'Deployment failed';
      
      // // Attach structured + human-readable detail onto a real Error so the
      // // engine's toFailedResult surfaces `reason` (via error.message) AND carries
      // // `componentErrors[]` through to the host PreviewResult.
      // const error = new Error(reason) as Error & { componentErrors?: string[] };
      // error.componentErrors = componentErrors;
      const detail = componentErrors.length > 0 ? componentErrors.join('\n') : undefined;
      return this.createFailureResult('Deployment failed. Preview will not be opened.', deployResult, detail, !!detail);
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
