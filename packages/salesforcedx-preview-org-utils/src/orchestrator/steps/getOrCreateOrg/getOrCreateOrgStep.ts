import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { StepEventEmitter } from '../../events/stepEventEmitter';
import { OrgManager } from '../../../orgManager/orgManager';

/**
 * Setup step that gets or creates a preview org
 */
export class GetOrCreateOrgStep extends BaseSetupStep {
  readonly name = 'getOrCreateOrg';
  private readonly orgManager: OrgManager;

  constructor(orgManager: OrgManager, eventEmitter?: StepEventEmitter, config?: GetOrCreateOrgConfig) {
    super('GetOrCreateOrgStep', eventEmitter, config);
    this.orgManager = orgManager;
  }

  shouldExecute(context: SetupContext): boolean {
    // Always execute if we don't have an org yet
    return !context.org;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    this.logger.info('Getting or creating preview org');

    const org = await this.orgManager.getOrCreatePreviewOrg();

    if (!org) {
      const errorMessage = 'No org selected for preview';
      this.logger.warn(errorMessage);
      context.uiService.showError(errorMessage);
      return this.createFailureResult(errorMessage);
    }

    // Update context with the org
    context.org = org;
    this.logger.info('Successfully obtained preview org', { username: org.getUsername() });

    return this.createSuccessResult('Preview org ready', { org });
  }
}
