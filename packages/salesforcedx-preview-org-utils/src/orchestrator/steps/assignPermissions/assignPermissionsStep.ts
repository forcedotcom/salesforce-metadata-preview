import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { AssignPermissionsConfig } from '../../contracts/setupStepConfig';
import { assignPermset } from './assignPermset';
import { scanPermissionSets } from './permissionSetScanner';
import { PreviewOrgConfig } from '../../../config/previewOrgConfig';

/**
 * Setup step that assigns permission sets to the preview org user
 */
export class AssignPermissionsStep extends BaseSetupStep {
  readonly name = 'assignPermissions';

  constructor(config?: AssignPermissionsConfig) {
    super('AssignPermissionsStep', config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
    // Only execute if we have an org and assignPermsets flag is true
    if (!context.org || !context.assignPermsets) {
      return false;
    }

    // Check if permission sets are already assigned
    try {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(context.org.getOrgId()));
      const isPermsetAssignmentDone = config.get('isPermsetAssignmentDone');

      if (isPermsetAssignmentDone === true) {
        this.logger.info('Skipping permission set assignment - already completed for this org');
        return false;
      }
    } catch (err) {
      // If config doesn't exist or can't be read, proceed with assignment
      this.logger.debug(
        'Could not read permission set assignment status from config, will proceed with assignment',
        err
      );
    }

    return true;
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

    let permsetFiles = scanPermissionSets(context.projectSourcePath);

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
