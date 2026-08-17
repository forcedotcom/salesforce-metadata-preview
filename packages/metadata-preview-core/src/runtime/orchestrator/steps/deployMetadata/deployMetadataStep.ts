import { DeployResult } from '@salesforce/source-deploy-retrieve';
import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { DeployMetadataConfig } from '../../contracts/setupStepConfig';
import { PreviewOrgRecord } from '../../../../sdk/previewStorage';
import { StepName } from '../stepNameEnum';
import { deployMetadata } from './deployMetadata';

/**
 * Aggregate component-level failure messages from a failed deploy response into
 * human-readable, display-safe strings — one entry per failure, formatted as
 * `"<FullName> (<Type>) - <message> (line:col)"`. The file path is deliberately
 * NOT included (it's noise for the surfaced message), and the trailing
 * `" (line:col)"` is omitted when the failure has no `lineNumber`. Returns `[]`
 * when there are no usable component failures, so the caller can distinguish an
 * actionable, agent-fixable deploy failure from a generic one.
 *
 * Reads the raw `response.details.componentFailures` shape directly (rather than
 * SDR's normalized `getFileResponses()` view) for two reasons: it preserves the
 * Metadata API's own failure ordering — which surfaces the ROOT cause before its
 * cascading downstream errors — and it walks the known shape rather than
 * stringifying the raw response (which would render `"[object Object]"` or a JS
 * stack). The API returns `componentFailures` as a SINGLE object (not an array)
 * when exactly one component fails — the common single-file preview case — so we
 * normalize to an array first (mirroring SDR's own `ensureArray` pattern) before
 * mapping, else the primary single-failure case would be missed.
 */
export function extractComponentErrors(deployResult: DeployResult | undefined): string[] {
  if (!deployResult) return [];
  // Append a `(line:col)` suffix when a line number is present (col defaults to
  // 0), so an agent/user can jump straight to the offending source location;
  // omitted entirely when there's no line number.
  const locSuffix = (lineNumber?: number | string, columnNumber?: number | string): string =>
    lineNumber != null && lineNumber !== '' ? ` (${lineNumber}:${columnNumber ?? 0})` : '';
  const raw = deployResult?.response?.details?.componentFailures;
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return (
    arr
      // Keep a failure when it's identifiable (name/type) OR carries a message —
      // it still tells the user/agent which component failed. Skip only a
      // fully-anonymous entry (no name, type, or message): it would render as
      // pure `? (?) - unknown error` noise with nothing actionable.
      .filter(c => c && (c.fullName || c.componentType || c.problem || c.problemType))
      .map(
        c =>
          `${c.fullName || c.componentType || '?'} (${c.componentType || '?'}) - ${
            c.problem || c.problemType || 'unknown error'
          }${locSuffix(c.lineNumber, c.columnNumber)}`
      )
  );
}

/**
 * Setup step that deploys the project's metadata to the preview org. Skips when
 * the record is already marked `isDeploymentDone`, and persists that flag on
 * success.
 */
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = StepName.DeployMetadata;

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

    // Destructive diff: pass the last-deployed baseline so a component removed
    // from source since then is deleted from the org in this same deploy. On the
    // first deploy there is no baseline yet, so `[]` is passed: nothing to delete,
    // and the deploy is purely constructive while still recording a baseline for
    // next time. (`[]` is a valid "nothing deployed before" baseline, distinct
    // from `undefined`, which `deployMetadata` treats as "skip the diff".)
    const previousDeployedComponents = context.record!.deployedComponents ?? [];

    const { deployResult, deployedComponents } = await context.uiService.withProgress(
      'Deploying metadata to org...',
      async () =>
        deployMetadata(
          context.connection!,
          sourcePaths,
          context.logger,
          timeout,
          context.record!.username,
          previousDeployedComponents
        )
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
      // Keep the raw DeployResult as the carried `error` so downstream diagnostics
      // retain the full response, and pass the readable component failures as the
      // `detail` chain (one entry per failing component) so the engine's
      // toFailedResult can thread them into the host PreviewResult. Only mark the
      // failure `fixable` when there are actionable component-level errors
      // (user-code an agent can repair); a generic deploy failure
      // (timeout/transport, top-level errorMessage only) stays unfixable.
      const componentErrors = extractComponentErrors(deployResult);
      const hasComponentErrors = componentErrors.length > 0;
      const detail = hasComponentErrors ? componentErrors : undefined;
      return this.createFailureResult(
        'Deployment failed. Preview will not be opened.',
        deployResult,
        detail,
        hasComponentErrors
      );
    }

    log.info('Deployment successful');
    // Carry the deployed baseline on the result so afterExecute can persist it as
    // the next deploy's destructive-diff baseline.
    return this.createSuccessResult('Metadata deployed successfully', { deployResult, deployedComponents });
  }

  /**
   * Update the persisted record after a successful deployment.
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    if (!result.success || !context.record) {
      return;
    }

    try {
      // Persist the deployed component baseline alongside the done flag, so the
      // NEXT deploy's destructive diff can detect what was removed from source.
      // Falls back to the existing baseline if the result didn't carry one (e.g.
      // a skipped/short-circuited deploy), never clobbering it with undefined.
      const deployedComponents =
        (result.data?.deployedComponents as PreviewOrgRecord['deployedComponents']) ??
        context.record.deployedComponents;
      const updated = { ...context.record, isDeploymentDone: true, deployedComponents };
      await context.storage.save(updated);
      // Keep the in-memory record in sync so later steps see the new flag.
      context.record = updated;
      this.log(context).debug('Updated deployment status in storage');
    } catch (err) {
      this.log(context).warn('Failed to update deployment status in storage', err);
    }
  }
}
