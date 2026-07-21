import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { deployMetadata } from './deployMetadata';

/**
 * Format a failed deploy response's component failures into a human-readable,
 * display-safe summary — one line per failure as `fileName: problem (line:col)`
 * (the `(line:col)` suffix is omitted when the failure has no `lineNumber`).
 * Returns `undefined` when there are no usable component failures so the caller
 * can distinguish an actionable, agent-fixable deploy failure from a generic one.
 * Deliberately does NOT stringify the raw response (which would render
 * `"[object Object]"` or a JS stack) — it walks the known shape instead.
 *
 * The Metadata API returns `componentFailures` as a SINGLE object (not an array)
 * when exactly one component fails — the common single-file preview case — so we
 * normalize to an array first (mirroring SDR's own `ensureArray` pattern) before
 * the length check, else the primary single-failure case would be missed.
 */
const extractComponentFailureSummary = (deployResult: any): string | undefined => {
  const raw = deployResult?.response?.details?.componentFailures;
  const failures = raw == null ? [] : Array.isArray(raw) ? raw : [raw];
  const lines = failures
    // A failure with no `problem` carries no actionable text — skip it rather
    // than emit a bare filename (or "undefined") into the agent-facing detail.
    .filter((f: any) => f?.problem)
    .map((f: any) => {
      const loc = f.lineNumber ? ` (${f.lineNumber}:${f.columnNumber || 0})` : '';
      const fileName = f.fileName ?? '(unknown component)';
      return `${fileName}: ${f.problem}${loc}`;
    });
  return lines.length === 0 ? undefined : lines.join('\n');
};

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
      // When component failures exist, thread their formatted summary as `detail`
      // and mark the failure `fixable` — it's a user-code error an agent can
      // repair by editing source. Deploy failures with no component failures
      // (e.g. a timeout or transport error) carry no detail and stay unfixable.
      const detail = extractComponentFailureSummary(deployResult);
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
