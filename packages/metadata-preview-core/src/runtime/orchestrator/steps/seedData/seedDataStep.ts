import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { SeedDataConfig } from '../../contracts/setupStepConfig';
import { StepName } from '../stepNameEnum';
import { messageOf, scrubSecrets } from '../../../utils/utils';

/**
 * Setup step that fills the preview org with generated sample records for the
 * objects the project uses. Runs last. Best-effort: it never fails the preview.
 * Skips once the record is marked `isSeedDone`.
 *
 * Skeleton: the scan / describe / generate / write pipeline is wired in later commits.
 */
export class SeedDataStep extends BaseSetupStep {
  readonly name = StepName.SeedData;

  constructor(config?: SeedDataConfig) {
    super('SeedDataStep', config);
  }

  shouldExecute(context: SetupContext): boolean {
    if (!context.connection || !context.record) return false;

    if (this.getStepConfig<SeedDataConfig>(context)?.enabled === false) {
      this.log(context).info('Skipping data seeding - disabled by the host');
      return false;
    }

    if (context.record.isSeedDone === true) {
      this.log(context).info('Skipping data seeding - already done for this org');
      return false;
    }

    return true;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    const validationError = this.requireConnection(context);
    if (validationError) return validationError;

    return this.createBestEffortResult('skipped', 'No objects to seed', { inserted: 0, succeeded: 0, failed: 0 });
  }

  /** Never fails the run: the scrubbed reason goes to the log only and the step reports success. */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const reason = scrubSecrets(messageOf(error));
    this.log(context).warn(`Data seeding failed; continuing without sample data: ${reason} (${duration}ms)`);
    return this.createBestEffortResult('failed', 'Data seeding failed', { succeeded: 0, failed: 0 });
  }
}
