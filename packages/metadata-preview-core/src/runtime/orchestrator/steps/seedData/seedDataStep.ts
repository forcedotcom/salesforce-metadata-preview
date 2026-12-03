import { BaseSetupStep, BestEffortOutcome } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { BaseStepConfig, SeedDataConfig } from '../../contracts/setupStepConfig';
import { StepName } from '../stepNameEnum';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { computeSeedFingerprint } from './seedFingerprint';
import { createFaker, generateSeedRecords, regeneratePicklists } from './seedGenerator';
import { planSeedOrder } from './seedPlanner';
import { writeSeedPlanFile } from './seedPlanWriter';
import { buildSeedObjects } from './seedSchema';
import { DEFAULT_MAX_OBJECTS, RECORDS_PER_OBJECT } from './seedTypes';
import { scanProjectUsage } from './seedUsage';
import { writeSeedRecords } from './seedWriter';

type SeedTally = { inserted: number; failed: number; timedOut?: boolean };

type SeedSettings = Required<Omit<SeedDataConfig, keyof BaseStepConfig>>;

const DEFAULTS: SeedSettings = { maxObjects: DEFAULT_MAX_OBJECTS };

/**
 * Seeding runs before the preview URL is minted, so it is capped. The base
 * class aborts the step's signal when this fires. A timeout of 0 would disable
 * the cap, and then the signal never fires.
 */
const SEED_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Supplies the Salesforce locale (`de_DE`) the sample data is generated in.
 * Planned, not yet effective: only the default locale is seeded today.
 */
export type SeedLocaleProvider = (context: SetupContext) => string | Promise<string>;

export interface SeedDataStepDeps {
  /** Locale injection point for planned localization; currently has no effect on the generated data. */
  localeProvider?: SeedLocaleProvider;
}

// Locale support is a planned goal, to be picked up later. For now the provider is
// plumbing only: `resolveFakerLocale` ignores its input, so only the default locale
// (en_US) is seeded whatever a provider returns.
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
 *   -> .seed-plan/<Object>.json per inserted object
 *
 * Runs last, so the project's permission sets are already assigned. Best-effort:
 * it never fails the preview.
 *
 * Cancellation: the base class passes a per-attempt `signal` to `doExecute`
 * and aborts it when the step times out (5 minutes). The timeout alone only
 * rejects the race; it does not stop in-flight scan, describe or writes, whose
 * late effects would hit the org after the step moved on. So the signal is
 * checked between phases (after scan, schema, project-root lookup, and before
 * writing) and passed to the writer, which stops between objects and chunks.
 * `onObjectWritten` still fires for chunks already inserted, so seed-plan files
 * list their ids; an object still being written when the timeout fires gets its
 * plan file when its insert returns. On timeout the result reports the rows
 * inserted so far (`onTimeout` marks the run, `handleError` reads the tally);
 * `failed` is a lower bound, as objects with no inserted row never report.
 * `context.signal` has no supplier yet (no orchestrator, engine or host sets it),
 * so only the step timeout aborts today.
 * With `timeout: 0` (no timeout) the signal never fires. Each
 * run has its own signal and shares no state with other runs on the same step instance, so a
 * newer run never aborts an older one. A run-wide cancel signal can be combined in via
 * `AbortSignal.any` without changing this step.
 *
 * Known and accepted: a timed-out or aborted seed run is left half done. Some
 * records are inserted and some seed plan files may be written. An insert call already in flight
 * is not interrupted. A create call that throws counts all its rows as failed though they may
 * exist in the org (handled later in the stack, PRs 80/81).
 */
export class SeedDataStep extends BaseSetupStep {
  readonly name = StepName.SeedData;

  /** Rows inserted so far, per run. The step instance is shared, so the tally is keyed by context. */
  private readonly tallies = new WeakMap<SetupContext, SeedTally>();

  private readonly localeProvider: SeedLocaleProvider;

  constructor(config?: SeedDataConfig, deps: SeedDataStepDeps = {}) {
    super('SeedDataStep', { ...config, timeout: config?.timeout ?? SEED_TIMEOUT_MS });
    this.localeProvider = deps.localeProvider ?? defaultLocaleProvider;
  }

  shouldExecute(context: SetupContext): boolean {
    if (!context.connection || !context.record) return false;

    if (this.getStepConfig<SeedDataConfig>(context)?.enabled === false) {
      this.log(context).info('Skipping data seeding - disabled by the host');
      return false;
    }

    return true;
  }

  protected async doExecute(context: SetupContext, signal: AbortSignal): Promise<SetupStepResult> {
    const validationError = this.requireConnection(context);
    if (validationError) return validationError;

    const log = this.log(context);
    const config = this.mergeConfig<SeedDataConfig & SeedSettings>(DEFAULTS, context);
    const connection = context.connection!;
    const record = context.record!;

    // The preview connection's username is the synthetic `<orgId>!preview`; a source or prod connection is not.
    if (connection.getUsername() !== `${record.orgId}!preview`) {
      log.warn('Not seeding: the connection is not this preview org');
      return this.createBestEffortResult('skipped', 'Not a preview org connection', {
        inserted: 0,
        succeeded: 0,
        failed: 0
      });
    }

    const tally: SeedTally = { inserted: 0, failed: 0 };
    this.tallies.set(context, tally);

    // The step's own timeout signal, plus the run-wide cancel signal when the host gives one.
    const abort = context.signal ? AbortSignal.any([signal, context.signal]) : signal;

    const { fsPaths } = await context.projectFiles.getSourcePaths();
    const usage = await scanProjectUsage(fsPaths, context.projectFiles, log, abort);
    if (abort.aborted) return this.stopped(log, 0, 0);
    const skips = (usage.unseedable ?? []).map(({ name, reason }) => `${name}: ${reason}`);
    for (const skip of skips) log.info(`Not seeding ${skip}`);
    if (usage.customObjects.length + usage.standardObjects.length === 0) {
      return this.createBestEffortResult(
        'skipped',
        'No objects to seed',
        { inserted: 0, succeeded: 0, failed: 0 },
        caveatsOf(skips)
      );
    }

    // Counts describe calls so a run where every describe failed is reported as failed, not skipped.
    let describes = 0;
    let describeFailures = 0;
    const counting = new Proxy(connection, {
      get: (target, key, receiver) =>
        key === 'describe'
          ? async (name: string) => {
              describes++;
              try {
                return await target.describe(name);
              } catch (error) {
                describeFailures++;
                throw error;
              }
            }
          : Reflect.get(target, key, receiver)
    });
    const skippedTypes: string[] = [];
    const objects = await buildSeedObjects(counting, usage, config.maxObjects, log, abort, skippedTypes);
    skips.push(...skippedTypes.map(name => `${name}: every record type was dropped`));
    for (const name of skippedTypes) log.info(`Not seeding ${name}: every record type was dropped`);
    if (abort.aborted) return this.stopped(log, 0, 0);
    if (objects.length === 0) {
      const allFailed = describes > 0 && describeFailures === describes;
      return this.createBestEffortResult(
        allFailed ? 'failed' : 'skipped',
        allFailed ? 'Every describe failed' : 'No seedable objects',
        {
          inserted: 0,
          succeeded: 0,
          failed: 0
        }
      );
    }

    const plan = planSeedOrder(objects);
    if (plan.dropped.length > 0)
      log.warn(
        `Not seeding ${plan.dropped.length} object(s) with a required lookup cycle or unseedable parent: ${plan.dropped.join(', ')}`
      );
    // Only planned objects get records; dropped ones are counted once, below.
    const counts = new Map(plan.order.map(name => [name, RECORDS_PER_OBJECT]));
    log.info(`Seeding ${plan.order.length} object(s), ${RECORDS_PER_OBJECT} record(s) each: ${plan.order.join(', ')}`);

    let projectRoot: string | undefined;
    try {
      projectRoot = await context.projectFiles.getProjectRoot?.();
    } catch {
      projectRoot = undefined;
    }
    if (!projectRoot) log.warn('The host gave no project root; not writing seed plan files');
    if (abort.aborted) return this.stopped(log, 0, 0);

    const locale = await this.localeProvider(context);
    if (abort.aborted) return this.stopped(log, 0, 0);
    const retryFaker = createFaker(undefined, locale);
    let shortfall = 0;
    const seenKeysByObject = new Map<string, Set<string>>();
    const byName = new Map(objects.map(o => [o.name, o]));
    const results = await context.uiService.withProgress('Adding sample data...', async () => {
      const generated = generateSeedRecords(
        objects.filter(o => counts.has(o.name)),
        counts,
        log,
        {
          locale,
          seenKeysByObject,
          onShortfall: (_name, requested, produced) => {
            shortfall += requested - produced;
          }
        }
      );
      return writeSeedRecords(
        connection,
        plan,
        byName,
        generated,
        {
          userId: record.userId,
          signal: abort,
          regenerate: (object, row, fields) =>
            regeneratePicklists(retryFaker, object, row, fields, seenKeysByObject.get(object.name)),
          onObjectWritten: async written => {
            tally.inserted += written.inserted;
            tally.failed += written.failed;
            const seeded = byName.get(written.object);
            if (projectRoot && seeded)
              await writeSeedPlanFile(
                context.projectFiles,
                projectRoot,
                {
                  orgId: record.orgId,
                  object: written.object,
                  fingerprint: computeSeedFingerprint(seeded, {
                    locale,
                    validationRules: usage.validationRules.get(written.object)
                  }),
                  records: written.records,
                  deferredReferences: plan.deferred.filter(d => d.object === written.object)
                },
                log
              );
          }
        },
        log
      );
    });

    const inserted = results.reduce((n, r) => n + r.inserted, 0);
    // Records lost to sanitizing, plus whole objects dropped for a required lookup cycle.
    const failed = results.reduce((n, r) => n + r.failed, 0) + shortfall + plan.dropped.length * RECORDS_PER_OBJECT;
    const linked = results.reduce((n, r) => n + (r.linked ?? 0), 0);
    const linkFailed = results.reduce((n, r) => n + (r.linkFailed ?? 0), 0);
    if (linked > 0 || linkFailed > 0)
      log.info(`Deferred lookups: ${linked} row update(s) succeeded, ${linkFailed} failed`);
    if (abort.aborted) return this.stopped(log, inserted, failed);
    const linkNote = linked > 0 || linkFailed > 0 ? `, ${linked} link update(s) applied, ${linkFailed} failed` : '';
    return this.createBestEffortResult(
      statusOf(inserted, failed),
      `Seeded ${inserted} record(s), ${failed} failed${linkNote}`,
      {
        inserted,
        succeeded: inserted,
        failed,
        ...(linkNote && { linked, linkFailed })
      },
      caveatsOf(skips)
    );
  }

  /** Half done on purpose: reported as failed. */
  private stopped(log: ReturnType<SeedDataStep['log']>, inserted: number, failed: number): SetupStepResult {
    log.warn(`Data seeding was stopped early; left half done (${inserted} inserted)`);
    return this.createBestEffortResult('failed', `Seeding stopped early: ${inserted} record(s) inserted`, {
      inserted,
      succeeded: inserted,
      failed
    });
  }

  /** Marks the run as timed out so handleError reports the rows already inserted. */
  protected onTimeout(context: SetupContext): void {
    const tally = this.tallies.get(context);
    if (tally) tally.timedOut = true;
  }

  /** Never fails the run: the scrubbed reason goes to the log only and the step reports success. */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const reason = scrubSecrets(messageOf(error));
    this.log(context).warn(`Data seeding failed; continuing without sample data: ${reason} (${duration}ms)`);
    const tally = this.tallies.get(context);
    if (tally?.timedOut) return this.stopped(this.log(context), tally.inserted, tally.failed);
    return this.createBestEffortResult('failed', 'Data seeding failed', { succeeded: 0, failed: 0 });
  }
}

/** One caveat per object that was left out on purpose; none when nothing was. */
const caveatsOf = (skips: string[]): string[] | undefined =>
  skips.length > 0 ? skips.map(skip => `Not seeding ${skip}`) : undefined;

/** Zero inserted and zero failed (objects planned, nothing written) counts as skipped. */
const statusOf = (inserted: number, failed: number): BestEffortOutcome => {
  if (inserted > 0) return failed > 0 ? 'partial' : 'succeeded';
  return failed > 0 ? 'failed' : 'skipped';
};
