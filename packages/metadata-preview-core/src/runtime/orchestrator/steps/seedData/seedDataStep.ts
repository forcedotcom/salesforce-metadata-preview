import { BaseSetupStep } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { BaseStepConfig, SeedDataConfig } from '../../contracts/setupStepConfig';
import { StepName } from '../stepNameEnum';
import { messageOf } from '../../../utils/utils';
import { generateSeedRecords } from './seedGenerator';
import { planSeedOrder } from './seedPlanner';
import { findProjectRoot, writeSeedPlanFile } from './seedPlanWriter';
import { buildSeedObjects } from './seedSchema';
import { DEFAULT_MAX_OBJECTS, RECORDS_PER_OBJECT, SeedStatus } from './seedTypes';
import { scanProjectUsage } from './seedUsage';
import { writeSeedRecords } from './seedWriter';

type SeedSettings = Required<Omit<SeedDataConfig, keyof BaseStepConfig>>;

const DEFAULTS: SeedSettings = { maxObjects: DEFAULT_MAX_OBJECTS };

/** Seeding runs before the preview URL is minted, so it is capped. */
const SEED_TIMEOUT_MS = 5 * 60 * 1000;

/** Supplies the Salesforce locale (`de_DE`) the sample data is generated in. */
export type SeedLocaleProvider = (context: SetupContext) => string | Promise<string>;

export interface SeedDataStepDeps {
  localeProvider?: SeedLocaleProvider;
}

// The locale is fixed to en_US for now. Localizing the sample data from the
// preview user's locale will be added later, through the injected provider.
const defaultLocaleProvider: SeedLocaleProvider = () => 'en_US';

/**
 * Setup step that fills the preview org with generated sample records for the
 * objects the project references: its custom objects with all fields, and the
 * standard objects it touches with only the fields it references (see
 * `scanProjectUsage`). Schema-only: no records are read from any org. The only
 * org reads are describe calls, including the minimal pull of required parents
 * (describe only, never setup objects, counted in the `maxObjects` cap).
 *
 *   scan project source -> describe (preview org) -> plan parents-first
 *   -> generate (faker, in the injected locale) -> wire lookups + write
 *   -> seed-plan/<Object>.json per inserted object
 *
 * Runs last, so the project's permission sets are already assigned. Best-effort:
 * it never fails the preview. Skips once the record is marked `isSeedDone`
 * (set only after a seeded or partial run; reset when the org is marked dirty).
 *
 * Cancellation: each run owns an AbortController. It is aborted when the step
 * times out (5 minutes) and when a newer seed run starts on this step instance
 * (a new preview), so the old writer stops between objects and chunks.
 *
 * Known and accepted: a timed-out or aborted seed run is left half done. Some
 * records are inserted, some seed-plan files may be written, and `isSeedDone`
 * is NOT set. The next preview seeds again. An insert call already in flight
 * is not interrupted.
 */
export class SeedDataStep extends BaseSetupStep {
  readonly name = StepName.SeedData;

  private readonly localeProvider: SeedLocaleProvider;
  /** The in-flight run's controller; aborted by a newer run or by the timeout. */
  private current?: AbortController;

  constructor(config?: SeedDataConfig, deps: SeedDataStepDeps = {}) {
    super('SeedDataStep', { timeout: SEED_TIMEOUT_MS, ...config });
    this.localeProvider = deps.localeProvider ?? defaultLocaleProvider;
  }

  protected onTimeout(): void {
    this.current?.abort();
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

    const log = this.log(context);
    this.current?.abort();
    const controller = new AbortController();
    this.current = controller;
    const config = this.mergeConfig<SeedDataConfig & SeedSettings>(DEFAULTS, context);
    const connection = context.connection!;
    const record = context.record!;

    const { fsPaths } = await context.projectFiles.getSourcePaths();
    const usage = await scanProjectUsage(fsPaths, context.projectFiles, log);
    if (usage.customObjects.length + usage.standardObjects.length === 0) {
      return this.createSuccessResult('No objects to seed', { status: 'skipped', inserted: 0 });
    }

    const objects = await buildSeedObjects(connection, usage, config.maxObjects, context.logger);
    if (objects.length === 0) {
      return this.createSuccessResult('No seedable objects', { status: 'skipped', inserted: 0 });
    }

    const plan = planSeedOrder(objects);
    if (plan.dropped.length > 0)
      log.warn(`Not seeding ${plan.dropped.length} object(s) with a required lookup cycle: ${plan.dropped.join(', ')}`);
    const counts = new Map(objects.map(o => [o.name, RECORDS_PER_OBJECT]));
    log.info(`Seeding ${plan.order.length} object(s), ${RECORDS_PER_OBJECT} record(s) each: ${plan.order.join(', ')}`);

    const projectRoot = await findProjectRoot(context.projectFiles, fsPaths);
    if (!projectRoot) log.warn('No sfdx-project.json found above the source paths; not writing seed-plan files');

    const locale = await this.localeProvider(context);
    const results = await context.uiService.withProgress('Adding sample data...', async () => {
      const generated = generateSeedRecords(objects, counts, context.logger, { locale });
      return writeSeedRecords(
        connection,
        plan,
        new Map(objects.map(o => [o.name, o])),
        generated,
        {
          userId: record.userId,
          signal: controller.signal,
          onObjectWritten: async written => {
            if (projectRoot)
              await writeSeedPlanFile(
                context.projectFiles,
                projectRoot,
                record.orgId,
                written.object,
                written.records,
                context.logger
              );
          }
        },
        context.logger
      );
    });

    const inserted = results.reduce((n, r) => n + r.inserted, 0);
    const failed = results.reduce((n, r) => n + r.failed, 0);
    if (controller.signal.aborted) {
      // Half done on purpose: reported as failed so `isSeedDone` stays unset.
      log.warn(`Data seeding was stopped early; left half done (${inserted} inserted)`);
      return this.createSuccessResult(`Seeding stopped early: ${inserted} record(s) inserted`, {
        status: 'failed' satisfies SeedStatus,
        inserted,
        failed
      });
    }
    const status = statusOf(inserted, failed);
    return this.createSuccessResult(`Seeded ${inserted} record(s), ${failed} failed`, { status, inserted, failed });
  }

  /**
   * Mark the record `isSeedDone` after a run that inserted data (seeded or
   * partial), so the next preview doesn't insert the same data again. Never
   * marked on `skipped` (nothing to seed, or nothing written) or on `failed`
   * (retried next time).
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    if (!result.success || !context.record || !isDone(result)) {
      return;
    }

    try {
      const updated = { ...context.record, isSeedDone: true };
      await context.storage.save(updated);
      context.record = updated;
      this.log(context).debug('Updated data seeding status in storage');
    } catch (err) {
      this.log(context).warn(`Failed to update data seeding status in storage: ${messageOf(err)}`);
    }
  }

  /** Never fails the run: the reason goes to the log and the step reports success. */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const reason = messageOf(error);
    this.log(context).warn(`Data seeding failed; continuing without sample data: ${reason} (${duration}ms)`);
    return this.createSuccessResult(`Data seeding failed: ${reason}`, { status: 'failed' satisfies SeedStatus });
  }
}

/** Zero inserted and zero failed (objects planned, nothing written) counts as skipped. */
const statusOf = (inserted: number, failed: number): SeedStatus => {
  if (inserted > 0) return failed > 0 ? 'partial' : 'seeded';
  return failed > 0 ? 'failed' : 'skipped';
};

const isDone = (result: SetupStepResult): boolean => {
  const status = result.data?.status;
  return status === 'seeded' || status === 'partial';
};
