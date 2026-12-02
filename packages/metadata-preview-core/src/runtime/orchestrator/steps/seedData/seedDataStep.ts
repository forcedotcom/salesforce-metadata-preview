import { BaseSetupStep, BestEffortOutcome } from '../../base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../contracts/setupContext';
import { BaseStepConfig, SeedDataConfig } from '../../contracts/setupStepConfig';
import { StepName } from '../stepNameEnum';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { computeSeedFingerprint } from './seedFingerprint';
import { acquireSeedLock } from './seedLock';
import { createFaker, generateSeedRecords, regeneratePicklists } from './seedGenerator';
import { planSeedOrder } from './seedPlanner';
import { SeedPlanInput, StoredSeedPlan, readSeedPlanFile, writeSeedPlanFile } from './seedPlanWriter';
import { buildWriteInputs, decideReseed, finalPlanRecords, isFullySeeded } from './seedReseed';
import { buildSeedObjects } from './seedSchema';
import { findSharedFailure } from './seedSharedFailure';
import { DEFAULT_MAX_OBJECTS, RECORDS_PER_OBJECT, SkippedObject } from './seedTypes';
import { scanProjectUsage } from './seedUsage';
import { SeedWriteResult, writeSeedRecords } from './seedWriter';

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
 * it never fails the preview. Whether to seed is decided per object from the
 * stored `.seed-plan` files (re-seed cases 1 to 4b, see `seedReseed.ts`); the
 * run is reported `skipped` only when every object is already fully seeded in
 * this org. Nothing is ever deleted from the org.
 *
 * Cancellation: the base class passes a per-attempt `signal` to `doExecute`
 * and aborts it when the step times out (5 minutes). The timeout alone only
 * rejects the race; it does not stop in-flight scan, describe or writes, whose
 * late effects would hit the org after the step moved on. So the signal is
 * checked between phases (after scan, schema, project-root lookup, and before
 * writing) and passed to the writer, which stops between objects and chunks.
 * `onObjectWritten` still fires for chunks already inserted, so seed-plan files
 * stay accurate. With `timeout: 0` (no timeout) the signal never fires. Each
 * run has its own signal and shares no state with other runs on the same step instance, so a
 * newer run never aborts an older one. A run-wide cancel signal can be combined in via
 * `AbortSignal.any` without changing this step.
 *
 * Known and accepted: a timed-out or aborted seed run is left half done. Some
 * records are inserted and some seed plan files may be written. An insert call already in flight
 * is not interrupted.
 */
export class SeedDataStep extends BaseSetupStep {
  readonly name = StepName.SeedData;

  private readonly localeProvider: SeedLocaleProvider;

  constructor(config?: SeedDataConfig, deps: SeedDataStepDeps = {}) {
    super('SeedDataStep', { timeout: SEED_TIMEOUT_MS, ...config });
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

  /**
   * Holds the project lock (see `seedLock.ts`) for the whole run, the late plan write retry included, and
   * releases it on success, failure, abort and timeout. After a timeout this still waits for the run to
   * stop, so the lock is not freed while writes may still happen.
   */
  protected async doExecute(context: SetupContext, signal: AbortSignal): Promise<SetupStepResult> {
    const held: { release?: () => Promise<void> } = {};
    try {
      return await this.seed(context, signal, held);
    } finally {
      await held.release?.();
    }
  }

  private async seed(
    context: SetupContext,
    signal: AbortSignal,
    held: { release?: () => Promise<void> }
  ): Promise<SetupStepResult> {
    const validationError = this.requireConnection(context);
    if (validationError) return validationError;

    const log = this.log(context);
    const config = this.mergeConfig<SeedDataConfig & SeedSettings>(DEFAULTS, context);
    const connection = context.connection!;
    const record = context.record!;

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

    let projectRoot: string | undefined;
    try {
      projectRoot = await context.projectFiles.getProjectRoot?.();
    } catch (error) {
      projectRoot = undefined;
      log.warn(`Could not get the project root: ${scrubSecrets(messageOf(error))}`);
    }
    if (!projectRoot) log.warn('The host gave no project root; not writing seed plan files');
    // Plan files need all of these. Without them nothing is written, and nothing is skipped for it.
    const pf = context.projectFiles;
    const canWritePlans = !!(projectRoot && pf.writeFile && pf.statPath && pf.realPath);
    if (projectRoot && !canWritePlans)
      log.warn('The host cannot write seed plan files (writeFile, statPath and realPath are needed)');
    if (abort.aborted) return this.stopped(log, 0, 0);

    // One seeding run per project at a time (concurrency only; it does not recover ids lost in a crash).
    // Taken before the plans are read, so no other run changes them between the read and the writes. A host
    // that cannot lock (no exclusive write, no deleteFile) or a missing project root: no lock, seed as before.
    if (canWritePlans) {
      const lock = await acquireSeedLock(pf, projectRoot, log, SEED_TIMEOUT_MS);
      if (lock.status === 'busy') {
        log.info('Skipping data seeding - another preview is seeding this project');
        return this.createBestEffortResult(
          'skipped',
          'Another preview is seeding this project',
          { inserted: 0, succeeded: 0, failed: 0 },
          caveatsOf(skips)
        );
      }
      if (lock.status === 'held') held.release = lock.release;
      if (abort.aborted) return this.stopped(log, 0, 0);
    }

    // Stored plans, read once per object (read-only, same guards as the writer).
    const storedPlans = new Map<string, StoredSeedPlan | undefined>();
    const readPlan = async (name: string): Promise<StoredSeedPlan | undefined> => {
      if (!projectRoot) return undefined;
      if (!storedPlans.has(name))
        storedPlans.set(name, await readSeedPlanFile(context.projectFiles, projectRoot, name, log));
      return storedPlans.get(name);
    };

    const skipped: SkippedObject[] = [];
    // Counts describe calls so a run where every describe failed is reported as failed, not skipped.
    let describes = 0;
    let describeFailures = 0;
    let lastDescribeError: unknown;
    const counting = new Proxy(connection, {
      get: (target, key, receiver) =>
        key === 'describe'
          ? async (name: string) => {
              describes++;
              try {
                return await target.describe(name);
              } catch (error) {
                describeFailures++;
                lastDescribeError = error;
                throw error;
              }
            }
          : Reflect.get(target, key, receiver)
    });
    const skippedTypes: string[] = [];
    const objects = await buildSeedObjects(counting, usage, config.maxObjects, log, abort, skippedTypes, {
      onDescribeUnavailable: (name, why) =>
        skipped.push({ object: name, reason: why ? `describe-unavailable: ${why}` : 'describe-unavailable' })
    });
    skips.push(...skippedTypes.map(name => `${name}: every record type was dropped`));
    for (const name of skippedTypes) log.info(`Not seeding ${name}: every record type was dropped`);
    if (abort.aborted) return this.stopped(log, 0, 0);
    if (objects.length === 0) {
      const allFailed = describes > 0 && describeFailures === describes;
      if (allFailed) {
        const reason = scrubSecrets(messageOf(lastDescribeError));
        log.warn(`Describe failed for every object: ${reason}`);
        return this.createBestEffortResult('failed', `Describe failed for every object: ${reason}`, {
          inserted: 0,
          succeeded: 0,
          failed: 0,
          ...countsOf([], skipped)
        });
      }
      return this.createBestEffortResult('skipped', 'No seedable objects', {
        inserted: 0,
        succeeded: 0,
        failed: 0,
        ...countsOf([], skipped)
      });
    }

    const plan = planSeedOrder(objects);
    if (plan.dropped.length > 0)
      log.warn(
        `Not seeding ${plan.dropped.length} object(s) with a required lookup cycle or unseedable parent: ${plan.dropped.join(', ')}`
      );

    const locale = await this.localeProvider(context);
    if (abort.aborted) return this.stopped(log, 0, 0);
    const byName = new Map(objects.map(o => [o.name, o]));
    // Only planned objects are seeded; dropped ones are counted once, below.
    const seedable = objects.filter(o => plan.order.includes(o.name));
    const fingerprints = new Map(
      seedable.map(o => [
        o.name,
        computeSeedFingerprint(o, { locale, validationRules: usage.validationRules.get(o.name) })
      ])
    );
    const plans = new Map<string, StoredSeedPlan | undefined>();
    for (const o of seedable) plans.set(o.name, await readPlan(o.name));
    if (abort.aborted) return this.stopped(log, 0, 0);
    const decisions = decideReseed({ objects: seedable, plans, fingerprints, orgId: record.orgId });
    const decisionOf = new Map(decisions.map(d => [d.object, d]));

    // Case 1 (and resumed) objects whose kept rows still wait for a deferred lookup (the last run did not set it, or it
    // failed): the writer sets it on them in its second pass. Writes only; no records are read.
    const relink = new Set(
      decisions
        .filter(
          d =>
            d.case === '1' &&
            (plans.get(d.object)?.deferredReferences?.length ?? 0) > 0 &&
            plan.deferred.some(x => x.object === d.object)
        )
        .map(d => d.object)
    );

    if (isFullySeeded(decisions) && plan.dropped.length === 0 && relink.size === 0) {
      log.info('Skipping data seeding - every object is already seeded in this org');
      return this.createBestEffortResult(
        'skipped',
        'Already seeded',
        { inserted: 0, succeeded: 0, failed: 0, ...countsOf([], skipped) },
        caveatsOf(skips)
      );
    }
    log.info(
      `Seeding ${plan.order.length} object(s), up to ${RECORDS_PER_OBJECT} record(s) each: ${plan.order
        .map(n => `${n} (case ${decisionOf.get(n)?.case}${decisionOf.get(n)?.resume ? ', resume' : ''})`)
        .join(', ')}`
    );

    // Rows to generate per object: only what each decision needs.
    const counts = new Map(
      plan.order
        .filter(n => (decisionOf.get(n)?.generateCount ?? 0) > 0)
        .map(n => [n, decisionOf.get(n)!.generateCount])
    );
    const retryFaker = createFaker(undefined, locale);
    let shortfall = 0;
    const seenKeysByObject = new Map<string, Set<string>>();
    const skipMap = new Map<string, string>();
    // Final plan writes that failed, kept whole so they can be tried once more after the writer returns.
    const unwritten = new Map<string, SeedPlanInput>();
    // The last final plan input per object, so the links still pending can be written into it after the second pass.
    const lastInput = new Map<string, SeedPlanInput>();
    const results = await context.uiService.withProgress('Adding sample data...', async () => {
      const generated = generateSeedRecords(
        seedable.filter(o => counts.has(o.name)),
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
      const inputs = buildWriteInputs(decisions, byName, generated);
      // Plan first, then insert. An object whose rows are all new to this org's plan (cases 2, 3, 4b) gets a
      // pending plan now: this org, `inProgress`, no fingerprint, no records. If that cannot be written, the
      // object is skipped, so rows are never inserted that a later run could not know about. Cases 1 and 4
      // already have a plan in place, and a plan left inProgress by an earlier run stays as it is: they are
      // not pre-written. The final write adds the fingerprint and drops `inProgress` once every row went in;
      // after a failed row the plan keeps the records and `inProgress`, so the next run tops up only the
      // missing rows. If the run dies between inserting an object's rows and that write, the rows' ids are
      // lost: the next run sees the pending plan with no records and may add duplicates. The project lock
      // does not change that: it only stops two previews from seeding the same project at once.
      if (canWritePlans) {
        for (const name of plan.order) {
          if (abort.aborted) break;
          const d = decisionOf.get(name);
          const c = d?.case;
          // A resumed plan whose rows are all there already (nothing to top up) only needs its final write.
          if (d?.resume && d.generateCount === 0) {
            const input: SeedPlanInput = {
              orgId: record.orgId,
              object: name,
              fingerprint: fingerprints.get(name)!,
              records: d.stored,
              deferredReferences: plans.get(name)?.deferredReferences ?? []
            };
            lastInput.set(name, input);
            if (!(await writeSeedPlanFile(pf, projectRoot!, input, log))) unwritten.set(name, input);
            continue;
          }
          if (!(c === '2' || c === '3' || c === '4b') || (inputs.rows.get(name) ?? []).length === 0) continue;
          const ok = await writeSeedPlanFile(
            pf,
            projectRoot!,
            { orgId: record.orgId, object: name, inProgress: true, records: [], deferredReferences: [] },
            log
          );
          if (ok) continue;
          log.warn(`Not seeding ${name}: its seed plan file cannot be written`);
          skipMap.set(name, 'plan-not-writable');
          skipped.push({ object: name, reason: 'plan-not-writable' });
        }
      }
      return writeSeedRecords(
        connection,
        plan,
        byName,
        inputs.rows,
        {
          userId: record.userId,
          signal: abort,
          knownIds: inputs.knownIds,
          relink,
          updateIds: inputs.updateIds,
          skip: skipMap,
          regenerate: (object, row, fields) =>
            regeneratePicklists(retryFaker, object, row, fields, seenKeysByObject.get(object.name)),
          onObjectFailed: (failedResult, pending) => {
            const shared = findSharedFailure({
              object: failedResult.object,
              failures: failedResult.failures,
              pending,
              components: usage.components,
              flowLabels: usage.flowLabels,
              componentKinds: usage.componentKinds
            });
            if (!shared) return;
            for (const s of shared.skipped) {
              if (skipMap.has(s.object)) continue;
              skipMap.set(s.object, s.reason);
              skipped.push(s);
            }
            log.warn(
              `Skipping ${shared.skipped.map(s => s.object).join(', ')}: ${shared.components.map(c => `${c.kind} ${c.name}`).join(', ')} failed on ${failedResult.object}`
            );
          },
          onObjectWritten: async written => {
            const seeded = byName.get(written.object);
            const decision = decisionOf.get(written.object);
            const records = decision && finalPlanRecords(decision, written);
            if (!canWritePlans || !seeded || !records) return;
            // The new fingerprint goes in last, and only when every row went through; the same write drops
            // `inProgress`. After a failed row the plan keeps the records, and: a case 4 plan keeps the old
            // fingerprint (the next run retries it, and old-schema rows are never reused as case 2 for the new
            // schema); any other plan (cases 2, 3, 4b and a resumed one) stays `inProgress` with no fingerprint,
            // so the next run tops up to RECORDS_PER_OBJECT rows. A case 1 plan never gets here: it inserts nothing.
            const keepsOld = decision.case === '4';
            const failedRow = written.failed > 0;
            const input: SeedPlanInput = {
              orgId: record.orgId,
              object: written.object,
              fingerprint: !failedRow
                ? fingerprints.get(written.object)!
                : keepsOld
                  ? plans.get(written.object)!.fingerprint
                  : undefined,
              ...(failedRow && !keepsOld && { inProgress: true }),
              records,
              deferredReferences: plan.deferred.filter(d => d.object === written.object)
            };
            lastInput.set(written.object, input);
            if (!(await writeSeedPlanFile(pf, projectRoot!, input, log))) unwritten.set(written.object, input);
          }
        },
        log
      );
    });

    // The plan lists every deferred lookup as pending when the rows are written. Now that the second pass
    // has run, keep only the ones that did not fully link, so the next run sets them on the kept rows too.
    if (canWritePlans) {
      for (const r of results) {
        if (!r.pendingLinks) continue;
        const stored = plans.get(r.object);
        const base =
          lastInput.get(r.object) ??
          (relink.has(r.object) && stored
            ? {
                orgId: record.orgId,
                object: r.object,
                fingerprint: stored.fingerprint,
                ...(stored.inProgress && { inProgress: true }),
                records: stored.records,
                deferredReferences: stored.deferredReferences
              }
            : undefined);
        const key = (d: { field: string; target: string }): string => `${d.field}>${d.target}`;
        const before = new Set((base?.deferredReferences ?? []).map(key));
        if (!base || (before.size === r.pendingLinks.length && r.pendingLinks.every(d => before.has(key(d))))) continue;
        const next: SeedPlanInput = { ...base, deferredReferences: r.pendingLinks };
        lastInput.set(r.object, next);
        if (unwritten.has(r.object)) unwritten.set(r.object, next);
        else if (!(await writeSeedPlanFile(pf, projectRoot!, next, log)))
          log.warn(
            `Could not update the pending links in the seed plan for ${r.object}; they will be set again next run`
          );
      }
    }

    // One more try for each final plan write that failed, also after an abort or a timeout: the rows are
    // in the org, so the plan is what keeps the next run from adding them again.
    const planWriteFailed: string[] = [];
    for (const [name, input] of unwritten) {
      if (!(await writeSeedPlanFile(pf, projectRoot!, input, log))) planWriteFailed.push(name);
    }
    if (planWriteFailed.length > 0)
      log.warn(
        `Could not write the seed plan for ${planWriteFailed.join(', ')}; rows exist in the org, so the next run may add duplicates`
      );

    const inserted = results.reduce((n, r) => n + r.inserted, 0);
    const updated = results.reduce((n, r) => n + r.updated, 0);
    // Records lost to sanitizing, plus whole objects dropped for a required lookup cycle.
    const failed = results.reduce((n, r) => n + r.failed, 0) + shortfall + plan.dropped.length * RECORDS_PER_OBJECT;
    const linked = results.reduce((n, r) => n + (r.linked ?? 0), 0);
    const linkFailed = results.reduce((n, r) => n + (r.linkFailed ?? 0), 0);
    const objectCounts = countsOf(results, skipped);
    if (skipped.length > 0)
      log.info(`Skipped ${skipped.length} object(s): ${skipped.map(s => `${s.object} (${s.reason})`).join('; ')}`);
    if (linked > 0 || linkFailed > 0)
      log.info(`Deferred lookups: ${linked} row update(s) succeeded, ${linkFailed} failed`);
    if (abort.aborted) return this.stopped(log, inserted + updated, failed);
    const linkNote = linked > 0 || linkFailed > 0 ? `, ${linked} link update(s) applied, ${linkFailed} failed` : '';
    const status = statusOf(inserted + updated, failed);
    const noPlanNote =
      !canWritePlans && inserted + updated > 0
        ? '; plan files were not written, so the rows may be duplicated next run'
        : '';
    return this.createBestEffortResult(
      // An object left out for an error (describe unavailable, shared failure, plan not writable) or a
      // final plan write that failed is not a clean success.
      status === 'succeeded' && (skipped.length > 0 || planWriteFailed.length > 0) ? 'partial' : status,
      `Seeded ${inserted + updated} record(s), ${failed} failed${linkNote}${noPlanNote}`,
      {
        inserted,
        updated,
        succeeded: inserted + updated,
        failed,
        ...objectCounts,
        ...(planWriteFailed.length > 0 && { planWriteFailed }),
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

  /** Never fails the run: the scrubbed reason goes to the log only and the step reports success. */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const reason = scrubSecrets(messageOf(error));
    this.log(context).warn(`Data seeding failed; continuing without sample data: ${reason} (${duration}ms)`);
    return this.createBestEffortResult('failed', 'Data seeding failed', { succeeded: 0, failed: 0 });
  }
}

/** One caveat per object that was left out on purpose; none when nothing was. */
const caveatsOf = (skips: string[]): string[] | undefined =>
  skips.length > 0 ? skips.map(skip => `Not seeding ${skip}`) : undefined;

/** Object counts for the step result: objects written clean, objects with failed rows, objects left out. */
const countsOf = (results: readonly SeedWriteResult[], skipped: readonly SkippedObject[]) => ({
  seeded: results.filter(r => r.inserted + r.updated > 0 && r.failed === 0).length,
  failedObjects: results.filter(r => r.failed > 0).length,
  skipped: skipped.length,
  skippedObjects: skipped
});

/** Zero inserted and zero failed (objects planned, nothing written) counts as skipped. */
const statusOf = (inserted: number, failed: number): BestEffortOutcome => {
  if (inserted > 0) return failed > 0 ? 'partial' : 'succeeded';
  return failed > 0 ? 'failed' : 'skipped';
};
