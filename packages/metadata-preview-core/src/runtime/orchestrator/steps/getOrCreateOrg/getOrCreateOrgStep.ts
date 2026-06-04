import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { OrgManager } from '../../../orgManager/orgManager';
import { isRetryablePreviewOrgError, PreviewOrgTemporarilyUnavailableError } from '../../../../sdk/previewOrgErrors';

/**
 * Setup step that gets or creates a preview org, setting `context.connection`
 * and `context.record` for the downstream steps.
 *
 * Retry policy: a transient `PreviewOrgTemporarilyUnavailableError` is retried
 * once after a ~60s wait. With the 3-minute per-step timeout, one wait plus two
 * create+poll cycles fits; a second wait would risk the timeout. All other
 * errors (eligibility/precondition) are non-retryable and fail fast.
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
