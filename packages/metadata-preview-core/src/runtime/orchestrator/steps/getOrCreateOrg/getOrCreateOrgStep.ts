import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { OrgManager } from '../../../orgManager/orgManager';

/**
 * Setup step that gets or creates a preview org.
 *
 * Phase 4c: now sets `context.connection` AND `context.record` from the
 * `OrgManager` handle, so downstream steps have access to both.
 */
export class GetOrCreateOrgStep extends BaseSetupStep {
  readonly name = 'getOrCreateOrg';
  private readonly orgManager: OrgManager;

  constructor(orgManager: OrgManager, config?: GetOrCreateOrgConfig) {
    super('GetOrCreateOrgStep', config);
    this.orgManager = orgManager;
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
}
