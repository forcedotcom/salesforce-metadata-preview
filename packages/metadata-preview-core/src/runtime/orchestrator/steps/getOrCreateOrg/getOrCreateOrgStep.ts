import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { OrgManager } from '../../../orgManager/orgManager';
import { isRetryablePreviewOrgError, PreviewOrgTemporarilyUnavailableError } from '../../../../sdk/previewOrgErrors';

/**
 * Setup step that gets or creates a preview org.
 *
 * Phase 4c: now sets `context.connection` AND `context.record` from the
 * `OrgManager` handle, so downstream steps have access to both.
 *
 * Retry policy: the underlying create+poll cycle can fail with a transient
 * `PreviewOrgTemporarilyUnavailableError`, which the server contract says to
 * retry after a short wait. We allow a single retry (`maxRetries: 1`) with a
 * ~60s base delay. With the 3-minute per-step timeout, one 60s wait plus two
 * create+poll cycles fits; a second wait would risk the timeout, so we cap at
 * one retry. Eligibility/precondition errors are non-retryable and fail fast.
 */
export class GetOrCreateOrgStep extends BaseSetupStep {
  readonly name = 'getOrCreateOrg';
  private readonly orgManager: OrgManager;

  constructor(orgManager: OrgManager, config?: GetOrCreateOrgConfig) {
    super('GetOrCreateOrgStep', {
      maxRetries: 1,
      retryDelayMs: 60000,
      // Keep the 60s base delay intact — without raising the cap the default
      // 10s ceiling would clamp it back down to 10s.
      maxRetryDelayMs: 60000,
      ...config
    });
    this.orgManager = orgManager;
  }

  /**
   * Only the transient preview-org errors (TEMPORARILY_UNAVAILABLE) are
   * retryable. Eligibility/precondition rejections and unrelated failures fail
   * fast — a fresh create with the same identity would fail identically.
   */
  protected isRetryable(error: unknown): boolean {
    return isRetryablePreviewOrgError(error);
  }

  shouldExecute(context: SetupContext): boolean {
    // Always execute if we don't have a connection yet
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

    // Update context with the connection AND record so subsequent steps can
    // both talk to the org and update pipeline flags through storage.
    context.connection = handle.connection;
    context.record = handle.record;

    log.info('Successfully obtained preview org', { username: handle.record.username });

    return this.createSuccessResult('Preview org ready', { record: handle.record });
  }

  /**
   * Surface a friendlier message for the transient case. After the single
   * retry is exhausted, a still-unavailable error would otherwise reach the
   * user as the raw server wording; replace it with actionable guidance.
   * Eligibility (`PreviewOrgIneligibleError`) and other errors keep their
   * `error.message` verbatim via the base handler.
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
