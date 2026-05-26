import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { AssignPermissionsConfig } from '../../contracts/setupStepConfig';
import { assignPermset } from './assignPermset';
import { scanPermissionSets } from './permissionSetScanner';
import { ILogger } from '../../../../sdk';

/**
 * Setup step that assigns permission sets to the preview org user
 */
export class AssignPermissionsStep extends BaseSetupStep {
  readonly name = 'assignPermissions';

  constructor(logger: ILogger, config?: AssignPermissionsConfig) {
    super(logger, config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
    // Only execute if we have an org and assignPermsets flag is true
    if (!context.org || !context.assignPermsets) {
      return false;
    }

    // Check if permission sets are already assigned
    try {
      const orgId = context.org.getOrgId();
      const metadata = await context.platform.previewOrgStore.get(orgId);

      if (metadata?.isPermsetAssignmentDone === true) {
        this.logger.info('Skipping permission set assignment - already completed for this org');
        return false;
      }
    } catch (err) {
      // If metadata doesn't exist or can't be read, proceed with assignment
      this.logger.warn('Could not read permission set assignment status, will proceed with assignment', {
        error: err instanceof Error ? err.message : String(err)
      });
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

    let permsetFiles = await scanPermissionSets(context.projectSourcePath, context.platform.fileSystem, this.logger);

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

    await context.platform.ui.withProgress(`Assigning permission sets: ${permsetFiles.join(', ')}...`, async () =>
      assignPermset(context.org!, permsetFiles, this.logger)
    );

    this.logger.info('Permission sets assigned successfully');
    return this.createSuccessResult(`Assigned ${permsetFiles.length} permission set(s)`, { permsets: permsetFiles });
  }

  /**
   * Update preview org metadata after successful permission set assignment
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    // Only update metadata if assignment was successful
    if (!result.success || !context.org) {
      return;
    }

    try {
      const orgId = context.org.getOrgId();
      const existingMetadata = await context.platform.previewOrgStore.get(orgId);

      await context.platform.previewOrgStore.save(orgId, {
        ...existingMetadata,
        isPermsetAssignmentDone: true
      });

      this.logger.debug('Updated permission set assignment status in metadata store');
    } catch (err) {
      this.logger.warn('Failed to update permission set assignment status');
    }
  }
}
