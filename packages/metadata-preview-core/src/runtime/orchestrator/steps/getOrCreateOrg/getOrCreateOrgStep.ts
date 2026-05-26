import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { GetOrCreateOrgConfig } from '../../contracts/setupStepConfig';
import { OrgManager } from '../../../orgManager/orgManager';
import { ILogger } from '../../../../sdk';

/**
 * Setup step that gets or creates a preview org
 */
export class GetOrCreateOrgStep extends BaseSetupStep {
  readonly name = 'getOrCreateOrg';
  private readonly orgManager: OrgManager;

  constructor(orgManager: OrgManager, logger: ILogger, config?: GetOrCreateOrgConfig) {
    super(logger, config);
    this.orgManager = orgManager;
  }

  shouldExecute(_context: SetupContext): boolean {
    return true;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    if (!context.org) {
      const errorMessage = 'No source org in context';
      this.logger.error(errorMessage);
      return this.createFailureResult(errorMessage);
    }

    const ui = context.platform.ui;
    const result = await ui.withProgress('Creating or Getting Existing Preview Org', async () => {
      const sourceConnection = context.org!.getConnection();

      let orgResult;
      try {
        orgResult = await this.orgManager.getOrCreatePreviewOrg(sourceConnection);
      } catch (error) {
        const errorMessage = `Failed to get or create preview org: ${error instanceof Error ? error.message : String(error)}`;
        ui.showError(errorMessage);
        throw new Error(errorMessage);
      }

      if (!orgResult) {
        const errorMessage = 'No preview org obtained';
        ui.showError(errorMessage);
        throw new Error(errorMessage);
      }

      const { org: previewOrg, orgId } = orgResult;

      context.results.set('previewOrgId', { success: true, data: orgId });
      context.org = previewOrg;

      return { org: previewOrg, orgId };
    });

    return this.createSuccessResult('Preview org ready', result);
  }
}
