import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { AssignPermissionsConfig } from '../../contracts/setupStepConfig';
import { assignPermset } from './assignPermset';
import { PermissionSetScanner } from './permissionSetScanner';
import { PreviewOrgConfig } from '../../../config/previewOrgConfig';

/**
 * Setup step that assigns permission sets to the preview org user
 */
export class AssignPermissionsStep extends BaseSetupStep {
  readonly name = 'assignPermissions';
  private readonly permissionSetScanner: PermissionSetScanner;

  constructor(config?: AssignPermissionsConfig) {
    super('AssignPermissionsStep', config);
    this.permissionSetScanner = new PermissionSetScanner();
  }

  shouldExecute(context: SetupContext): boolean {
    // Only execute if we have an org and assignPermsets flag is true
    return !!context.org && context.assignPermsets;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    // Validate org exists
    const validationError = this.requireOrg(context);
    if (validationError) return validationError;

    // Merge config from context
    const config = this.mergeConfig<AssignPermissionsConfig>(
      {
        failOnDuplicate: false
      },
      context
    );

    this.logger.info('Scanning for permission sets', {
      projectSourcePath: context.projectSourcePath,
      config
    });

    let permsetFiles = this.permissionSetScanner.scanPermissionSets(context.projectSourcePath);

    // Apply filtering based on config
    if (config.allowedPermsets && config.allowedPermsets.length > 0) {
      permsetFiles = permsetFiles.filter(ps => config.allowedPermsets!.includes(ps));
      this.logger.debug('Filtered by allowed list', { permsetFiles });
    }

    if (config.excludedPermsets && config.excludedPermsets.length > 0) {
      permsetFiles = permsetFiles.filter(ps => !config.excludedPermsets!.includes(ps));
      this.logger.debug('Filtered by excluded list', { permsetFiles });
    }

    if (permsetFiles.length === 0) {
      this.logger.debug('No permission sets found to assign');
      return this.createSuccessResult('No permission sets to assign', { permsetCount: 0 });
    }

    this.logger.info('Assigning permission sets', { permsets: permsetFiles });

    await context.uiService.withProgress(`Assigning permission sets: ${permsetFiles.join(', ')}...`, async () =>
      assignPermset(context.org!, permsetFiles)
    );

    this.logger.info('Permission sets assigned successfully');
    return this.createSuccessResult(`Assigned ${permsetFiles.length} permission set(s)`, { permsets: permsetFiles });
  }

  /**
   * Update PreviewOrgConfig after successful permission set assignment
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    // Only update config if assignment was successful
    if (!result.success || !context.org) {
      return;
    }

    try {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(context.org.getOrgId()));
      config.set('isPermsetAssignmentDone', true);
      await config.write();
      this.logger.debug('Updated permission set assignment status in config');
    } catch (err) {
      this.logger.warn('Failed to update permission set assignment status in config', err);
    }
  }
}
