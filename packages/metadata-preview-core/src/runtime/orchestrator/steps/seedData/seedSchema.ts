import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { decodeBase64 } from './decodeBase64';
import { DEFAULT_MAX_OBJECTS, SeedField, SeedFieldKind, SeedObject, SeedReference } from './seedTypes';
import { ProjectUsage, seedObjectKind } from './seedUsage';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { codeOf, isTransientError } from './seedWriter';

/** The slice of a describe field result the seeder reads. */
export interface DescribeFieldLike {
  name: string;
  label: string;
  type: string;
  createable: boolean;
  nillable: boolean;
  defaultedOnCreate: boolean;
  calculated?: boolean;
  autoNumber?: boolean;
  custom?: boolean;
  /** `richtextarea` / `plaintextarea` on textarea fields. */
  extraTypeInfo?: string | null;
  htmlFormatted?: boolean;
  dependentPicklist?: boolean;
  controllerName?: string | null;
  unique?: boolean;
  externalId?: boolean;
  length?: number;
  precision?: number;
  /** Digit limit on int fields; describe leaves `precision` at 0 for them. */
  digits?: number;
  scale?: number;
  referenceTo?: string[];
  /** `validFor`: base64 bitmap over the controller's values, set on dependent picklists. */
  picklistValues?: Array<{ value: string; active: boolean; validFor?: string | null }>;
}

/** The slice of a describe sObject result the seeder reads. */
export interface DescribeSObjectLike {
  name: string;
  label: string;
  createable: boolean;
  /** Three-character id prefix of the object's records; null or absent for objects without one. */
  keyPrefix?: string | null;
  /** True for list and hierarchy custom settings: config, never seeded. */
  customSetting?: boolean;
  fields: DescribeFieldLike[];
  recordTypeInfos?: Array<{
    recordTypeId: string;
    available: boolean;
    master: boolean;
    active?: boolean;
    developerName?: string;
  }>;
}

const KIND_BY_DESCRIBE_TYPE: Record<string, SeedFieldKind> = {
  string: 'string',
  combobox: 'string',
  encryptedstring: 'string',
  textarea: 'textarea',
  picklist: 'picklist',
  multipicklist: 'multipicklist',
  email: 'email',
  phone: 'phone',
  url: 'url',
  date: 'date',
  datetime: 'datetime',
  time: 'time',
  int: 'int',
  double: 'double',
  currency: 'currency',
  percent: 'percent',
  boolean: 'boolean'
};

/** Fields that make a standard record readable, kept even when the project doesn't reference them. */
const IDENTITY_FIELDS = new Set(['name', 'firstname', 'lastname', 'subject', 'title']);

/** Compound parents (`BillingAddress`, `Location__c`); their parts are separate fields. */
const COMPOUND_TYPES = new Set(['address', 'location']);

/** Bit `i` of a decoded `validFor` bitmap (most significant bit first). */
const bitSet = (bytes: Uint8Array, i: number): boolean =>
  i >> 3 < bytes.length && (bytes[i >> 3] & (0x80 >> (i & 7))) !== 0;

/**
 * Dependent picklist rules: value -> controller values it's valid for. Bits
 * index the controller's describe picklist values (inactive ones included), or
 * false/true for a checkbox controller.
 */
function dependency(
  f: DescribeFieldLike,
  byName: Map<string, DescribeFieldLike>
): Record<string, string[]> | undefined {
  const controller = f.controllerName ? byName.get(f.controllerName) : undefined;
  if (!f.dependentPicklist || !controller) return undefined;
  const controllerValues =
    controller.type === 'boolean' ? ['false', 'true'] : (controller.picklistValues ?? []).map(p => p.value);
  // Picklist values come from the org: no prototype, so "__proto__" and "constructor" are plain keys.
  const rules: Record<string, string[]> = Object.create(null);
  for (const p of f.picklistValues ?? []) {
    if (!p.active) continue;
    const bytes = p.validFor ? decodeBase64(p.validFor) : undefined;
    rules[p.value] = bytes ? controllerValues.filter((_, i) => bitSet(bytes, i)) : [];
  }
  return rules;
}

/**
 * With state and country picklists on, the text `BillingState` / `BillingCountry`
 * must match the codes; the org derives them from `BillingStateCode` /
 * `BillingCountryCode`, so only the codes are filled.
 */
function derivedFromCodes(describe: DescribeSObjectLike): Set<string> {
  const names = new Set(describe.fields.map(f => f.name));
  const out = new Set<string>();
  for (const name of names) {
    const prefix = name.match(/^(\w*)CountryCode$/)?.[1];
    if (prefix === undefined) continue;
    out.add(`${prefix}Country`);
    if (names.has(`${prefix}StateCode`)) out.add(`${prefix}State`);
  }
  return out;
}

/** Describes run in waves of this many at once. */
const DESCRIBE_CONCURRENCY = 5;

/**
 * Describe calls allowed per `maxObjects`. `maxObjects` caps objects seeded;
 * this caps every attempted describe (failed, skipped and non-createable ones
 * included) so a project full of unusable objects cannot eat the step timeout.
 */
export const DESCRIBE_BUDGET_FACTOR = 3;

/** Safety net on required parents pulled past `maxObjects`; far above any real parent chain. */
export const MAX_PULLED = 50;

/**
 * The one rule for which target a lookup uses, shared by {@link toSeedObject}
 * and {@link requiredParents}: the first `referenceTo` target already in
 * `present`, else the first that is seedable (could be pulled in), else
 * `referenceTo[0]`. Names come back lowercased. Undefined when there are none.
 */
export function lookupTarget(referenceTo: string[] | undefined, present: ReadonlySet<string>): string | undefined {
  const targets = (referenceTo ?? []).map(t => t.toLowerCase());
  return targets.find(t => present.has(t)) ?? targets.find(t => seedObjectKind(t) !== 'excluded') ?? targets[0];
}

/**
 * A required lookup that can point at User (not `OwnerId`) is filled with the preview user, never
 * with another target. A polymorphic one (`User` plus `Account`, say) must not pull the other
 * target into the seed set just to satisfy it. Shared by {@link toSeedObject}, {@link requiredParents}
 * and the alternate-target retry so all three agree.
 */
const isRequiredUserRef = (f: DescribeFieldLike, required: boolean): boolean =>
  required && f.name !== 'OwnerId' && !!f.referenceTo?.some(t => t.toLowerCase() === 'user');

/**
 * Map a describe to a {@link SeedObject}. Keeps only fields the user can set on
 * insert. A reference is kept when it points at an object in `seedSet`
 * (polymorphic lookups: see {@link lookupTarget}); a required one to an object
 * outside the set is kept too, so the planner drops this object. User lookups
 * and assignable record types are kept separately: they resolve per org at
 * write time, never through the generator.
 *
 * `fieldsInUse` (lowercased API names) narrows the fields to what the project
 * uses: a field is kept if it's in the set, required, an identity field
 * (Name, Subject, ...), or the controller of a kept dependent picklist. The caller passes it for every
 * object except a custom object the project defines (those keep all fields); standard objects have
 * dozens of fields the user never touches. Omit it to keep every field.
 *
 * `forcedControllers` (internal): a dependent picklist is only valid against its controller's value, so
 * the controller of every kept dependent picklist is kept too, even when the project does not use it.
 * Only a createable controller is forced; otherwise the dependency is dropped and the value is unconstrained.
 *
 * A required field of a kind the seeder cannot fill (id, base64, long, ...) is skipped with a
 * warning to `logger`; the object stays seedable, but its inserts will likely fail.
 */
export function toSeedObject(
  describe: DescribeSObjectLike,
  seedSet: ReadonlySet<string>,
  fieldsInUse?: ReadonlySet<string>,
  logger?: ILogger
): SeedObject {
  const fields: SeedField[] = [];
  const references: SeedReference[] = [];
  const userReferences: string[] = [];
  const byName = new Map(describe.fields.map(f => [f.name, f]));
  const derived = derivedFromCodes(describe);

  // Formula, auto-number, system and compound-parent fields are never writable.
  const writable = (f: DescribeFieldLike): boolean =>
    !(f.calculated || f.autoNumber || COMPOUND_TYPES.has(f.type) || derived.has(f.name)) && !!f.createable;
  const isRequired = (f: DescribeFieldLike): boolean => !f.nillable && !f.defaultedOnCreate;
  const wanted = (f: DescribeFieldLike): boolean =>
    !fieldsInUse || isRequired(f) || fieldsInUse.has(f.name.toLowerCase()) || IDENTITY_FIELDS.has(f.name.toLowerCase());
  // A dependent picklist is only valid against its controller's value, so the controller of any
  // kept dependent is kept too, even when the project does not use it. Only if it is createable.
  const forcedControllers = new Set<string>();
  for (const f of describe.fields) {
    const kind = KIND_BY_DESCRIBE_TYPE[f.type];
    if (!f.dependentPicklist || !f.controllerName || (kind !== 'picklist' && kind !== 'multipicklist')) continue;
    const controller = byName.get(f.controllerName);
    if (controller && writable(f) && wanted(f) && writable(controller)) forcedControllers.add(controller.name);
  }

  for (const f of describe.fields) {
    if (!writable(f)) continue;
    const required = isRequired(f);
    if (!wanted(f) && !forcedControllers.has(f.name)) continue;

    if (f.type === 'reference') {
      if (isRequiredUserRef(f, required)) {
        userReferences.push(f.name);
        continue;
      }
      const target = lookupTarget(f.referenceTo, seedSet);
      if (target && seedSet.has(target)) references.push({ field: f.name, target, required });
      // OwnerId defaults to the running user; other User lookups point at the preview user.
      else if (f.referenceTo?.some(t => t.toLowerCase() === 'user') && f.name !== 'OwnerId')
        userReferences.push(f.name);
      // A required lookup to a target that is not seeded can never insert: keep the edge
      // so the planner drops this object (and its dependents) instead of ignoring it.
      else if (required && target && f.name !== 'OwnerId' && f.name !== 'RecordTypeId')
        references.push({ field: f.name, target, required });
      continue;
    }

    const kind = KIND_BY_DESCRIBE_TYPE[f.type];
    if (!kind) {
      if (required) {
        logger?.warn(
          `Required field ${describe.name}.${f.name} has unsupported type "${f.type}" and is skipped; inserts of ${describe.name} will likely fail`
        );
      }
      continue;
    }

    const field: SeedField = { name: f.name, label: f.label, kind, required };
    if (f.length) field.length = f.length;
    const precision = kind === 'int' ? f.digits || f.precision : f.precision;
    if (precision) field.precision = precision;
    if (f.scale !== undefined && (kind === 'double' || kind === 'currency' || kind === 'percent')) {
      field.scale = f.scale;
    }
    if (kind === 'picklist' || kind === 'multipicklist') {
      field.picklistValues = (f.picklistValues ?? []).filter(p => p.active).map(p => p.value);
      // A picklist with no active values can't be filled validly; let the org default it.
      if (field.picklistValues.length === 0) continue;
      // A non-createable controller is never kept: drop the dependency, the value is then unconstrained.
      const controller = f.controllerName ? byName.get(f.controllerName) : undefined;
      // A controller with no active values is dropped above and can never hold a value, so no value of
      // this dependent is valid. Dropping the dependent (the org defaults it) keeps inserts valid; keeping
      // it as independent would write values the org rejects for a restricted dependent.
      if (
        f.dependentPicklist &&
        controller &&
        writable(controller) &&
        controller.type !== 'boolean' &&
        !(controller.picklistValues ?? []).some(p => p.active)
      ) {
        continue;
      }
      const validFor = controller && writable(controller) ? dependency(f, byName) : undefined;
      if (validFor) Object.assign(field, { controller: f.controllerName!, validFor });
    }
    if (kind === 'textarea' && (f.extraTypeInfo === 'richtextarea' || f.htmlFormatted)) field.richText = true;
    if (f.unique || f.externalId) field.unique = true;
    fields.push(field);
  }

  // A controller that ended up not kept (e.g. no active values) leaves its dependents unconstrained.
  const kept = new Set(fields.map(f => f.name));
  for (const field of fields) {
    if (field.controller && !kept.has(field.controller)) {
      delete field.controller;
      delete field.validFor;
    }
  }

  const assignable = (describe.recordTypeInfos ?? []).filter(rt => rt.available && !rt.master && rt.active !== false);
  const recordTypeIds = assignable.map(rt => rt.recordTypeId);
  const named = assignable.filter(rt => rt.developerName);
  return {
    name: describe.name.toLowerCase(),
    label: describe.label,
    ...(describe.keyPrefix && { keyPrefix: describe.keyPrefix }),
    fields,
    references,
    userReferences,
    recordTypeIds,
    ...(named.length > 0 && {
      recordTypeNames: Object.fromEntries(named.map(rt => [rt.recordTypeId, rt.developerName!]))
    })
  };
}

/**
 * Required parents of a described object: without them the child can never
 * insert. This is the only org fetch for objects the project does not
 * reference, and it is minimal:
 * - describe only, never record queries;
 * - required lookups only (not nillable, not defaulted); optional lookups are never pulled;
 * - setup objects (User, Group, ...) are never pulled; a child needing one
 *   reports "No User records" instead;
 * - parents of parents are followed only while each link is required;
 * - pulled parents count toward the describe budget but not the `maxObjects` cap
 *   (without them the child could not be seeded at all).
 * The target follows {@link lookupTarget}; a required lookup that can point at User is
 * filled with the preview user instead and pulls nothing (see {@link isRequiredUserRef}).
 */
function requiredParents(describe: DescribeSObjectLike, present: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const f of describe.fields) {
    if (f.type !== 'reference' || !f.createable) continue;
    const required = !f.nillable && !f.defaultedOnCreate;
    const target = lookupTarget(f.referenceTo, present);
    if (!required || !target || f.name === 'OwnerId' || isRequiredUserRef(f, required)) continue;
    if (seedObjectKind(target) !== 'excluded') out.push(target);
  }
  return out;
}

/** Wait before the one retry of a wave's transient failures. */
export const DESCRIBE_RETRY_DELAY_MS = 5000;

export interface BuildSeedObjectsOptions {
  /** Injectable for tests. Must resolve early when the signal aborts. Default: a timer that the signal wakes. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Wait before the one retry of a wave's transient failures. Default {@link DESCRIBE_RETRY_DELAY_MS}. */
  retryDelayMs?: number;
  /** Called for an object that is left out of this run because its describe failed or describing stopped, with why. */
  onDescribeUnavailable?: (name: string, reason?: string) => void;
}

/** A timer that the signal wakes up early. */
const sleepUnlessAborted = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

/** An expired or invalid session: nothing else in this run can work, so it is never retried. */
const isAuthError = (error: unknown): boolean =>
  /INVALID_SESSION_ID|INVALID_LOGIN|INVALID_AUTH_HEADER|SESSION_EXPIRED|session expired|invalid session/i.test(
    `${codeOf(error) ?? ''} ${messageOf(error)}`
  );

/** Worth one more try: network errors, timeouts, limits, HTTP 5xx. Not-found and invalid-type errors are not. */
const isTransientCall = (error: unknown): boolean => isTransientError(codeOf(error), messageOf(error));

/**
 * Run one call per name, all at once. Failures that may pass (see {@link isTransientCall}) are tried once
 * more together after a single wait (abort-aware; skipped when aborted), not one wait per name. Other
 * failures are final at once. `stop` says why no further wave should run: a session error, or every call
 * of the wave failed twice.
 */
async function settleWave<T>(
  names: string[],
  run: (name: string) => Promise<T>,
  options: BuildSeedObjectsOptions,
  signal?: AbortSignal
): Promise<{ results: PromiseSettledResult<T>[]; stop?: string }> {
  const attempt = (list: string[]): Promise<PromiseSettledResult<T>[]> =>
    Promise.allSettled(list.map(async n => run(n)));
  const authStop = (rs: PromiseSettledResult<T>[]): string | undefined => {
    const auth = rs.find(r => r.status === 'rejected' && isAuthError(r.reason)) as PromiseRejectedResult | undefined;
    return auth && `session error: ${scrubSecrets(messageOf(auth.reason))}`;
  };
  const results = await attempt(names);
  const first = authStop(results);
  if (first) return { results, stop: first };
  const retry = results.flatMap((r, i) => (r.status === 'rejected' && isTransientCall(r.reason) ? [i] : []));
  if (retry.length === 0 || signal?.aborted) return { results };
  await (options.sleep ?? sleepUnlessAborted)(options.retryDelayMs ?? DESCRIBE_RETRY_DELAY_MS, signal);
  if (signal?.aborted) return { results };
  const again = await attempt(retry.map(i => names[i]));
  retry.forEach((i, k) => (results[i] = again[k]));
  const stop = authStop(again);
  if (stop) return { results, stop };
  if (retry.length === names.length && again.every(r => r.status === 'rejected'))
    return {
      results,
      stop: `every call of a wave failed twice: ${scrubSecrets(messageOf((again[0] as PromiseRejectedResult).reason))}`
    };
  return { results };
}

/**
 * Describe the objects on the preview org and return them as
 * {@link SeedObject}s, in waves of parallel describes.
 *
 * Seeds the objects the project defines or references (custom first, then
 * referenced standard objects) plus the required parents of whatever was
 * described (see {@link requiredParents} for the minimal pull: describe only,
 * required lookups only, no setup objects; exempt from the cap, counted in the describe budget). Never
 * enumerates org objects. Transient describe failures of a wave are retried once after
 * {@link DESCRIBE_RETRY_DELAY_MS} (abort-aware); other failures, such as not-found, are not retried. An object
 * whose describe fails is skipped and reported through `options.onDescribeUnavailable`: there is no local
 * fallback schema. Breaker: after a session error, or when a whole wave fails twice, no further wave runs and
 * the objects not yet described are reported the same way.
 * Objects the project defines keep every field; everything else keeps only the
 * fields the project references plus required and identity fields. Capped at
 * `maxObjects` in queue order: most-used objects first (`usage.objectUseCounts`, a missing entry is 0), then by name. Objects past the cap or not createable are
 * dropped with a log.
 *
 * When `signal` aborts, no further describe wave starts; what was described so far is returned.
 *
 * Lookup targets are chosen again at the end against everything actually
 * described ({@link toSeedObject} via {@link lookupTarget}), so a required
 * polymorphic lookup whose first-choice target was never described still
 * points at another described `referenceTo` candidate instead of dropping the child.
 */
export async function buildSeedObjects(
  connection: Connection,
  usage: Pick<ProjectUsage, 'customObjects' | 'standardObjects' | 'definedObjects' | 'fieldsInUse'> & {
    /** Per object, how many times the project uses it; orders the queue so the cap keeps the most-used. */
    objectUseCounts?: ReadonlyMap<string, number>;
  },
  requestedMaxObjects: number,
  logger: ILogger,
  signal?: AbortSignal,
  /** Receives the names of objects left out because every record type was dropped. */
  skippedForRecordTypes?: string[],
  options: BuildSeedObjectsOptions = {}
): Promise<SeedObject[]> {
  // The cap comes from the host: anything but a whole number (NaN, 2.5, Infinity, undefined) uses the default.
  const maxObjects = Number.isInteger(requestedMaxObjects) ? requestedMaxObjects : DEFAULT_MAX_OBJECTS;
  // Nothing may be seeded: no describes, and no cap warning for a deliberate zero.
  if (maxObjects <= 0) return [];
  const lowered = (names: string[]): string[] => names.map(n => n.toLowerCase());
  const defined = new Set(lowered(usage.definedObjects));
  const describes = new Map<string, DescribeSObjectLike>();
  const tried = new Set<string>();
  const counts = new Map<string, number>();
  for (const [k, v] of usage.objectUseCounts ?? []) counts.set(k.toLowerCase(), (counts.get(k.toLowerCase()) ?? 0) + v);
  const uses = (n: string): number => counts.get(n) ?? 0;
  // Most-used first so the `maxObjects` cut keeps them; name breaks ties.
  let queue = [...new Set(lowered([...usage.customObjects, ...usage.standardObjects]))].sort(
    (a, b) => uses(b) - uses(a) || (a < b ? -1 : a > b ? 1 : 0)
  );
  // Required parents are exempt from `maxObjects`: they do not count against it, even when the project
  // also references them (without them the child cannot insert). Two bounds remain: the describe budget,
  // and MAX_PULLED as a safety net against a runaway chain of required parents.
  const pulled = new Set<string>();
  const built = (): number => [...describes.keys()].filter(k => !pulled.has(k)).length;
  const budget = Math.ceil(maxObjects * DESCRIBE_BUDGET_FACTOR);
  let budgetHit = false;

  let stopped = false;
  const drain = async (): Promise<void> => {
    while (queue.length > 0 && !stopped) {
      if (signal?.aborted) {
        logger.warn('Seed describe stopped early: aborted');
        break;
      }
      const pending = queue.filter(n => !tried.has(n));
      if (pending.length === 0) break;
      if (tried.size >= budget) {
        budgetHit = true;
        break;
      }
      let room = maxObjects - built();
      const wave: string[] = [];
      for (const n of pending) {
        if (wave.length >= Math.min(DESCRIBE_CONCURRENCY, budget - tried.size)) break;
        if (pulled.has(n)) wave.push(n);
        else if (room > 0) {
          wave.push(n);
          room--;
        }
      }
      if (wave.length === 0) break;
      queue = queue.filter(n => !wave.includes(n) && !tried.has(n));
      wave.forEach(n => tried.add(n));
      const { results, stop } = await settleWave(
        wave,
        async name => (await connection.describe(name)) as unknown as DescribeSObjectLike,
        options,
        signal
      );
      results.forEach((result, i) => {
        const name = wave[i];
        if (result.status === 'rejected') {
          // No local fallback schema: seeding runs after a successful deploy, so describe is the source of
          // truth, and a describe failure means the writes would fail too.
          const reason = scrubSecrets(messageOf(result.reason));
          logger.warn(`Skipping ${name}: describe failed: ${reason}`);
          options.onDescribeUnavailable?.(name, reason);
          return;
        }
        if (!result.value.createable) {
          logger.info(`Skipping ${name}: not createable`);
          return;
        }
        if (result.value.customSetting) {
          logger.info(`Skipping ${name}: custom setting`);
          return;
        }
        describes.set(name, result.value);
        const present = new Set([...describes.keys(), ...queue]);
        for (const parent of requiredParents(result.value, present)) {
          if (tried.has(parent)) continue;
          if (!pulled.has(parent)) {
            if (pulled.size >= MAX_PULLED) {
              if (!signal?.aborted)
                logger.warn(`Seed required-parent limit (${MAX_PULLED}) reached; not pulling ${parent}`);
              continue;
            }
            pulled.add(parent);
          }
          // Exempt and first in line, even when the project already queued it behind the cap.
          queue = [parent, ...queue.filter(n => n !== parent)];
        }
      });
      if (stop) {
        // Report what would have been described, by the same room rule as a wave: the cap still applies.
        stopped = true;
        let left = maxObjects - built();
        const unreached = queue.filter(n => !tried.has(n) && (pulled.has(n) || left-- > 0));
        logger.warn(`Stopped describing (${stop}); not described: ${unreached.join(', ') || 'none'}`);
        for (const name of unreached) options.onDescribeUnavailable?.(name, stop);
        queue = [];
      }
    }
  };
  await drain();
  // A required polymorphic lookup whose chosen target was never described (failed, not createable, cut by
  // the budget) may have other `referenceTo` candidates: try those once so the child is not dropped needlessly.
  if (!signal?.aborted && !stopped) {
    const alternates = new Set<string>();
    const described = new Set(describes.keys());
    for (const d of describes.values()) {
      for (const f of d.fields) {
        const required = !f.nillable && !f.defaultedOnCreate;
        if (
          f.type !== 'reference' ||
          !f.createable ||
          !required ||
          f.name === 'OwnerId' ||
          isRequiredUserRef(f, required)
        )
          continue;
        const targets = (f.referenceTo ?? []).map(t => t.toLowerCase());
        if (targets.length < 2 || targets.some(t => described.has(t))) continue;
        const next = targets.find(t => !tried.has(t) && !queue.includes(t) && seedObjectKind(t) !== 'excluded');
        if (next) alternates.add(next);
      }
    }
    if (alternates.size > 0) {
      for (const a of alternates) {
        if (pulled.size >= MAX_PULLED) {
          logger.warn(`Seed required-parent limit (${MAX_PULLED}) reached; not pulling ${a}`);
          continue;
        }
        queue.push(a);
        pulled.add(a);
      }
      await drain();
    }
  }
  if (budgetHit && !signal?.aborted) {
    logger.warn(
      `Seed describe budget (${budget} = ${DESCRIBE_BUDGET_FACTOR} x maxObjects ${maxObjects}) reached after ${tried.size} describes; not describing: ${queue.filter(n => !tried.has(n)).join(', ')}`
    );
  } else if (!budgetHit && !signal?.aborted) {
    const left = queue.filter(n => !tried.has(n));
    if (left.length > 0) logger.warn(`Seed object cap (${maxObjects}) reached; not seeding: ${left.join(', ')}`);
  }

  const seedSet = new Set(describes.keys());
  const described: SeedObject[] = [];
  for (const [key, d] of describes) {
    // Objects the project defines keep every field; the rest only what the project uses.
    const all = seedObjectKind(d.name) === 'custom' && defined.has(key);
    const obj = toSeedObject(d, seedSet, all ? undefined : fieldsFor(usage.fieldsInUse, key), logger);
    if (key === 'account' && d.fields.some(f => f.name.toLowerCase() === 'personemail')) {
      obj.recordTypeIds = await withoutPersonTypes(connection, obj.recordTypeIds ?? [], logger);
    }
    described.push(obj);
  }
  return withRecordTypePicklists(connection, described, logger, options, signal, skippedForRecordTypes);
}

/**
 * Narrow each object's picklists per record type from `layouts()`, in waves of
 * {@link DESCRIBE_CONCURRENCY}. A failed call warns and keeps the object-wide values; transient failures are
 * retried and a session error or a wave that fails twice stops the remaining waves (same helper as describe). An object whose
 * custom record types are all dropped is left out, so the planner drops its required children too.
 */
async function withRecordTypePicklists(
  connection: Connection,
  objects: SeedObject[],
  logger: ILogger,
  options: BuildSeedObjectsOptions,
  signal?: AbortSignal,
  skippedNames?: string[]
): Promise<SeedObject[]> {
  const withTypes = objects.filter(o => (o.recordTypeIds ?? []).length > 0);
  const skipped = new Set<SeedObject>();
  for (let i = 0; i < withTypes.length && !signal?.aborted; i += DESCRIBE_CONCURRENCY) {
    const wave = withTypes.slice(i, i + DESCRIBE_CONCURRENCY);
    // An async wrapper turns a synchronous throw into a rejection too.
    const { results, stop } = await settleWave(
      wave.map(o => o.name),
      async name => (await connection.sobject(name).layouts()) as unknown as DescribeLayoutsLike,
      options,
      signal
    );
    results.forEach((result, j) => {
      const obj = wave[j];
      if (result.status === 'rejected') {
        logger.warn(
          `Could not read record type picklists for ${obj.name} (${scrubSecrets(messageOf(result.reason))}); keeping all values`
        );
        return;
      }
      narrowByRecordType(obj, result.value, logger);
      if (obj.recordTypeIds!.length === 0) {
        logger.warn(`Skipping ${obj.name}: every record type was dropped`);
        skipped.add(obj);
        skippedNames?.push(obj.name);
      }
    });
    if (stop) {
      logger.warn(`Stopped reading record type picklists (${stop}); keeping all values for the rest`);
      break;
    }
  }
  return objects.filter(o => !skipped.has(o));
}

/** 15-char form of an id, so 15 and 18-char ids compare equal. */
const id15 = (id: string): string => id.slice(0, 15);

/** The slice of a describe layouts result the seeder reads: per record type picklist values. */
export interface DescribeLayoutsLike {
  recordTypeMappings?: Array<{
    recordTypeId: string;
    picklistsForRecordType?: Array<{ picklistName: string; picklistValues?: Array<{ value: string }> }>;
  }>;
}

/**
 * Limit each record type's picklist values to what the layouts allow. A field the mapping does
 * not list keeps all values. A record type left with no value for a required picklist is dropped.
 */
function narrowByRecordType(obj: SeedObject, layouts: DescribeLayoutsLike, logger: ILogger): void {
  const picklists = obj.fields.filter(f => f.picklistValues && (f.kind === 'picklist' || f.kind === 'multipicklist'));
  const mappings = new Map((layouts.recordTypeMappings ?? []).map(m => [id15(m.recordTypeId), m]));
  const narrowed: Record<string, Record<string, string[]>> = {};
  const kept: string[] = [];
  for (const rt of obj.recordTypeIds ?? []) {
    const allowed = new Map(
      (mappings.get(id15(rt))?.picklistsForRecordType ?? []).map(p => [
        p.picklistName,
        new Set((p.picklistValues ?? []).map(v => v.value))
      ])
    );
    const values: Record<string, string[]> = {};
    for (const f of picklists) {
      const ok = allowed.get(f.name);
      if (ok) values[f.name] = f.picklistValues!.filter(v => ok.has(v));
    }
    const empty = picklists.find(f => f.required && values[f.name]?.length === 0);
    if (empty) {
      logger.warn(`Dropping record type ${rt} of ${obj.name}: no allowed value for required picklist ${empty.name}`);
      continue;
    }
    kept.push(rt);
    if (Object.keys(values).length > 0) narrowed[rt] = values;
  }
  obj.recordTypeIds = kept;
  if (Object.keys(narrowed).length > 0) obj.recordTypePicklists = narrowed;
}

/**
 * With Person Accounts on, some Account record types are person types; business
 * rows built with them fail (they need LastName, not Name). Describe has no flag
 * for it, so ask RecordType. On failure keep the list as is.
 */
async function withoutPersonTypes(connection: Connection, ids: string[], logger: ILogger): Promise<string[]> {
  if (ids.length === 0) return ids;
  try {
    const res = await connection.query<{ Id: string }>(
      "SELECT Id FROM RecordType WHERE SobjectType = 'Account' AND IsPersonType = true"
    );
    const person = new Set(res.records.map(r => id15(r.Id)));
    return ids.filter(id => !person.has(id15(id)));
  } catch (e) {
    logger.warn(
      `Could not look up Person Account record types (${scrubSecrets(messageOf(e))}); keeping all record types`
    );
    return ids;
  }
}

// `fieldsInUse` keys and field names are already lowercase (see scanProjectUsage), so a plain lookup is enough.
const fieldsFor = (map: ReadonlyMap<string, ReadonlySet<string>>, name: string): ReadonlySet<string> =>
  map.get(name) ?? new Set();
