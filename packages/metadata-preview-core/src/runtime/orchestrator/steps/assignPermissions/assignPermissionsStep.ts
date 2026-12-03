import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { AssignPermissionsConfig } from '../../contracts/setupStepConfig';
import { StepName } from '../stepNameEnum';
import { assignPermset } from './assignPermset';

/**
 * Setup step that assigns the project's permission sets to the preview-org user.
 * Skips when `assignPermsets` is off or the record is already marked
 * `isPermsetAssignmentDone`, and persists that flag on success.
 */
export class AssignPermissionsStep extends BaseSetupStep {
  readonly name = StepName.AssignPermissions;

  constructor(config?: AssignPermissionsConfig) {
    super('AssignPermissionsStep', config);
  }

  async shouldExecute(context: SetupContext): Promise<boolean> {
    if (!context.connection || !context.record || !context.assignPermsets) {
      return false;
    }

    if (context.record.isPermsetAssignmentDone === true) {
      this.log(context).info('Skipping permission set assignment - already completed for this org');
      return false;
    }

    return true;
  }

  protected async doExecute(context: SetupContext, _signal: AbortSignal): Promise<SetupStepResult> {
    const log = this.log(context);

    const validationError = this.requireConnection(context);
    if (validationError) return validationError;

    // Perms only reaches doExecute when shouldExecute was true (assignPermsets on
    // and not already done), so the stage is naturally gated out of the plan
    // otherwise. The stepper label drops the interpolated permset list that the
    // withProgress toast below keeps.
    context.stagePlanner?.reportPerms();

    const config = this.mergeConfig<AssignPermissionsConfig>({}, context);

    log.info('Listing permission sets', { config });

    let permsetFiles = await context.projectFiles.listPermissionSets();

    // Apply filtering based on config
    if (config.allowedPermsets && config.allowedPermsets.length > 0) {
      permsetFiles = permsetFiles.filter(ps => config.allowedPermsets!.includes(ps));
      log.debug('Filtered by allowed list', { permsetFiles });
    }

    if (config.excludedPermsets && config.excludedPermsets.length > 0) {
      permsetFiles = permsetFiles.filter(ps => !config.excludedPermsets!.includes(ps));
      log.debug('Filtered by excluded list', { permsetFiles });
    }

    if (permsetFiles.length === 0) {
      log.debug('No permission sets found to assign');
      return this.createSuccessResult('No permission sets to assign', { permsetCount: 0 });
    }

    log.info('Assigning permission sets', { permsets: permsetFiles });

    const userId = context.record!.userId;
    if (!userId) {
      // userId is captured from PreviewOrgInfo.User at create time and required
      // to assign permission sets (the preview connection can't resolve it —
      // see assignPermset). A record without it is a legacy/incomplete record;
      // fail clearly rather than POST a PermissionSetAssignment with no assignee.
      const message = 'Preview-org record is missing userId; cannot assign permission sets';
      log.error(message);
      return this.createFailureResult(message);
    }

    await context.uiService.withProgress(`Assigning permission sets: ${permsetFiles.join(', ')}...`, async () =>
      assignPermset(context.connection!, userId, context.record!.username, permsetFiles, context.logger)
    );

    log.info('Permission sets assigned successfully');
    return this.createSuccessResult(`Assigned ${permsetFiles.length} permission set(s)`, { permsets: permsetFiles });
  }

  /**
   * Update the persisted record after a successful permission set assignment.
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    if (!result.success || !context.record) {
      return;
    }

    try {
      const updated = { ...context.record, isPermsetAssignmentDone: true };
      await context.storage.save(updated);
      context.record = updated;
      this.log(context).debug('Updated permission set assignment status in storage');
    } catch (err) {
      this.log(context).warn('Failed to update permission set assignment status in storage', err);
    }
  }
}
