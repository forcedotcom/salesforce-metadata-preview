import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { StepName } from '../stepNameEnum';
import { PREVIEW_ORG_POLL_TIMEOUT_MS } from '../../../orgManager/previewOrgPollConfig';
import { OrgManager } from '../../../orgManager/orgManager';
import { isRetryablePreviewOrgError, PreviewOrgTemporarilyUnavailableError } from '../../../../sdk/previewOrgErrors';

/** Per-run attempt counter, keyed weakly on the run's context (steps are shared across runs). */
const attemptsByContext = new WeakMap<SetupContext, number>();

/**
 * Setup step that gets or creates a preview org, setting `context.connection`
 * and `context.record` for the downstream steps.
 *
 * Retry policy: a transient `PreviewOrgTemporarilyUnavailableError` is retried
 * once after a ~60s wait. On that final attempt, an existing org that still
 * can't be verified (indeterminate liveness, young-org missing token) is
 * replaced with a fresh org rather than failing — the pre-W-24932247 outcome,
 * now only after the retry has given a usable org the chance to recover. All
 * other errors (eligibility/precondition) are non-retryable and fail fast. The poll-timeout and step-timeout errors are not
 * PreviewOrgErrors either, so they never trigger a retry.
 *
 * The per-step timeout is a fresh `Promise.race` per attempt (the retry backoff
 * sleeps outside it). Its race timer starts before the create/identity
 * round-trips, so it must run longer than the inner poll timeout — otherwise the
 * generic step timeout wins and we lose the inner poll's named
 * `PreviewOrgCreatePollTimeout`. See the `timeout` value below.
 */
export class GetOrCreateOrgStep extends BaseSetupStep {
  readonly name = StepName.GetOrCreateOrg;
  private readonly orgManager: OrgManager;

  constructor(orgManager: OrgManager, config?: GetOrCreateOrgConfig) {
    super('GetOrCreateOrgStep', {
      maxRetries: 1,
      retryDelayMs: 60000,
      // Raise the backoff cap so the 60s base isn't clamped to the 10s default.
      maxRetryDelayMs: 60000,
      // Longer than the inner poll timeout (+60s margin) so the poll's own named
      // timeout fires first; see the class doc.
      timeout: PREVIEW_ORG_POLL_TIMEOUT_MS + 60000,
      // A caller-supplied config (incl. an explicit `timeout`) still wins.
      ...config
    });
    this.orgManager = orgManager;
  }

  protected isRetryable(error: unknown): boolean {
    return isRetryablePreviewOrgError(error);
  }

  shouldExecute(context: SetupContext): boolean {
    return !context.connection;
  }

  protected async doExecute(context: SetupContext, _signal: AbortSignal): Promise<SetupStepResult> {
    const log = this.log(context);
    log.info('Getting or creating preview org');

    // Seed the dynamic stage plan the moment create-vs-reuse is decided (so the
    // org stage — including the "Reusing..." label on a warm org — fires). Also
    // capture that decision so the orchestrator can stamp it on this step's
    // telemetry: reusing a warm org is near-instant, creating a fresh one is the
    // slow 1-2 min path, so the split is a key performance signal.
    let isReuse: boolean | undefined;
    // Attempts are counted per run in a WeakMap keyed on the run's context (the
    // step instance is shared across runs). The last allowed attempt may replace
    // an unverified org.
    const attempt = (attemptsByContext.get(context) ?? 0) + 1;
    attemptsByContext.set(context, attempt);
    const isFinalAttempt = attempt > (this.config.maxRetries || 0);
    const handle = await this.orgManager.getOrCreatePreviewOrg(
      resolution => {
        isReuse = resolution.isReuse;
        context.stagePlanner?.onOrgResolved(resolution);
      },
      // Capture the source org id as soon as it resolves so a failure BEFORE a
      // preview org exists still carries sourceOrgId out to the failed run's
      // telemetry.
      sourceOrgId => {
        context.sourceOrgId = sourceOrgId;
      },
      { recreateIfUnverified: isFinalAttempt }
    );

    if (!handle) {
      // Log and return the failure result carrying the human-usable message; the
      // engine surfaces it once (gated on rendersPreviewFailures) and uses this
      // `message` as the `reason`, so the sentinel never leaks into the UI.
      const errorMessage = 'No org selected for preview';
      log.warn(errorMessage);
      return this.createFailureResult(errorMessage);
    }

    // Subsequent steps read both to talk to the org and update pipeline flags.
    context.connection = handle.connection;
    context.record = handle.record;

    log.info('Successfully obtained preview org', { username: handle.record.username });

    // `attempt` lets telemetry separate a retried run (which includes the ~60s
    // backoff in its duration) from a first-try reuse or create.
    return this.createSuccessResult('Preview org ready', { record: handle.record, isReuse, attempt });
  }

  /**
   * Replace a still-unavailable error (after the retry is exhausted) with
   * actionable guidance instead of the raw server wording. Other errors keep
   * their `error.message` via the base handler.
   */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    if (error instanceof PreviewOrgTemporarilyUnavailableError) {
      const friendly = new PreviewOrgTemporarilyUnavailableError(
        'Preview is temporarily unavailable, please try again in a few minutes',
        { errorCode: error.errorCode, cause: error }
      );
      return super.handleError(friendly, context, duration);
    }
    return super.handleError(error, context, duration);
  }
}
