import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { PREVIEW_ORG_POLL_TIMEOUT_MS } from '../../../orgManager/previewOrgPollConfig';
import { OrgManager } from '../../../orgManager/orgManager';
import { isRetryablePreviewOrgError, PreviewOrgTemporarilyUnavailableError } from '../../../../sdk/previewOrgErrors';

/**
 * Setup step that gets or creates a preview org, setting `context.connection`
 * and `context.record` for the downstream steps.
 *
 * Retry policy: a transient `PreviewOrgTemporarilyUnavailableError` is retried
 * once after a ~60s wait. All other errors (eligibility/precondition) are
 * non-retryable and fail fast.
 *
 * Timeout reconciliation: the per-step timeout is enforced PER ATTEMPT — a fresh
 * `Promise.race([doExecute, setTimeout(timeout)])` is built each attempt, and
 * the retry backoff sleeps OUTSIDE that race. The per-step timeout must be
 * STRICTLY GREATER than the inner poll timeout so the inner's own typed
 * `PreviewOrgCreatePollTimeout` fires before the outer generic step-timeout race
 * (which starts earlier, before the create/identity round-trips). The `+60000`
 * is conservative margin for that race, not backoff accounting.
 *
 * Retry non-firing: the poll-timeout SfError and the step-timeout Error are both
 * non-retryable (neither is a PreviewOrgError), so neither triggers a retry —
 * this is error TYPING, not timeout sizing.
 */
export class GetOrCreateOrgStep extends BaseSetupStep {
  readonly name = 'getOrCreateOrg';
  private readonly orgManager: OrgManager;

  constructor(orgManager: OrgManager, config?: GetOrCreateOrgConfig) {
    super('GetOrCreateOrgStep', {
      maxRetries: 1,
      retryDelayMs: 60000,
      // Raise the backoff cap so the 60s base isn't clamped to the 10s default.
      maxRetryDelayMs: 60000,
      // Must be strictly greater than the inner poll timeout so the poll's own
      // named PreviewOrgCreatePollTimeout fires before this outer race (the outer
      // timer starts before the create/identity round-trips). +60s is conservative
      // race margin, not backoff accounting (backoff sleeps outside the timed race).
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

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    const log = this.log(context);
    log.info('Getting or creating preview org');

    const handle = await this.orgManager.getOrCreatePreviewOrg();

    if (!handle) {
      const errorMessage = 'No org selected for preview';
      log.warn(errorMessage);
      context.uiService.showError(errorMessage);
      return this.createFailureResult(errorMessage);
    }

    // Subsequent steps read both to talk to the org and update pipeline flags.
    context.connection = handle.connection;
    context.record = handle.record;

    log.info('Successfully obtained preview org', { username: handle.record.username });

    return this.createSuccessResult('Preview org ready', { record: handle.record });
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
