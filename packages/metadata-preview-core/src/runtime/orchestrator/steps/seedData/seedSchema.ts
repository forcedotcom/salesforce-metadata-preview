import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { decodeBase64 } from './decodeBase64';
import { SeedField, SeedFieldKind, SeedObject, SeedReference } from './seedTypes';
import { ProjectUsage, seedObjectKind } from './seedUsage';
import { LocalFieldDef } from './seedUsageExtractors';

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
  /** True for list and hierarchy custom settings: config, never seeded. */
  customSetting?: boolean;
  fields: DescribeFieldLike[];
  recordTypeInfos?: Array<{ recordTypeId: string; available: boolean; master: boolean; active?: boolean }>;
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
  const rules: Record<string, string[]> = {};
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

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Describes run in waves of this many at once. */
const DESCRIBE_CONCURRENCY = 5;

/**
 * Describe calls allowed per `maxObjects`. `maxObjects` caps objects seeded;
 * this caps every attempted describe (failed, skipped and non-createable ones
 * included) so a project full of unusable objects cannot eat the step timeout.
 */
export const DESCRIBE_BUDGET_FACTOR = 3;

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
 * Map a describe to a {@link SeedObject}. Keeps only fields the user can set on
 * insert. A reference is kept when it points at an object in `seedSet`
 * (polymorphic lookups: see {@link lookupTarget}); a required one to an object
 * outside the set is kept too, so the planner drops this object. User lookups
 * and assignable record types are kept separately: they resolve per org at
 * write time, never through the generator.
 *
 * `fieldsInUse` (lowercased API names) narrows the fields to what the project
 * uses: a field is kept if it's in the set, required, an identity field
 * (Name, Subject, ...), or the controller of a kept dependent picklist. Used for standard objects, which have
 * dozens of fields the user never touches. Omit it to keep every field.
 */
export function toSeedObject(
  describe: DescribeSObjectLike,
  seedSet: ReadonlySet<string>,
  fieldsInUse?: ReadonlySet<string>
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
    if (!kind) continue;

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
      const validFor = controller && writable(controller) ? dependency(f, byName) : undefined;
      if (validFor) Object.assign(field, { controller: f.controllerName!, validFor });
    }
    if (kind === 'textarea' && (f.extraTypeInfo === 'richtextarea' || f.htmlFormatted)) field.richText = true;
    if (f.unique || f.externalId) field.unique = true;
    fields.push(field);
  }

  const recordTypeIds = (describe.recordTypeInfos ?? [])
    .filter(rt => rt.available && !rt.master && rt.active !== false)
    .map(rt => rt.recordTypeId);
  return {
    name: describe.name.toLowerCase(),
    label: describe.label,
    fields,
    references,
    userReferences,
    recordTypeIds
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
 * A custom parent the org cannot describe falls back to the schema built from
 * project source (see {@link localSeedObject}).
 */
function requiredParents(describe: DescribeSObjectLike, present: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const f of describe.fields) {
    if (f.type !== 'reference' || !f.createable) continue;
    const required = !f.nillable && !f.defaultedOnCreate;
    const target = lookupTarget(f.referenceTo, present);
    if (!required || !target || f.name === 'OwnerId') continue;
    if (seedObjectKind(target) !== 'excluded') out.push(target);
  }
  return out;
}

/** Length of the Name field in the source-built fallback schema. */
const LOCAL_NAME_LENGTH = 80;

/**
 * Fallback schema for a custom object the preview org could not describe
 * (not found by describe, e.g. not deployed yet). Built only from project
 * source, with no further org calls: a required `Name` (omitted when it is AutoNumber) plus the referenced
 * custom fields whose type the project source defines as text, date or number.
 * Fields of any other or unknown type are dropped. No lookups: their targets are unknown.
 */
export function localSeedObject(
  name: string,
  fieldsInUse: ReadonlySet<string> = new Set(),
  localFields: ReadonlyMap<string, LocalFieldDef> = new Map(),
  nameType?: string
): SeedObject {
  // An AutoNumber Name is generated by the org and rejects writes, so it is left out.
  const fields: SeedField[] =
    nameType === 'AutoNumber'
      ? []
      : [{ name: 'Name', label: 'Name', kind: 'string', required: true, length: LOCAL_NAME_LENGTH }];
  for (const lower of [...fieldsInUse].sort()) {
    // Lowercased in `fieldsInUse`; only custom fields are safe to write blind.
    if (!lower.endsWith('__c')) continue;
    const def = localFields.get(lower);
    // Only text, date and number types are modeled. Anything else (checkbox, picklist, lookup,
    // email, formula, roll-up, unknown) has no definition and is dropped, never defaulted to text.
    if (def) fields.push({ name: lower, label: lower, required: false, ...def });
  }
  return { name: name.toLowerCase(), label: name, fields, references: [] };
}

/**
 * Describe the objects on the preview org and return them as
 * {@link SeedObject}s, in waves of parallel describes.
 *
 * Seeds the objects the project defines or references (custom first, then
 * referenced standard objects) plus the required parents of whatever was
 * described (see {@link requiredParents} for the minimal pull: describe only,
 * required lookups only, no setup objects; exempt from the cap, counted in the describe budget). Never
 * enumerates org objects. A custom object that describe cannot find falls back
 * to the source-built {@link localSeedObject}; a standard one is skipped.
 * Objects the project defines keep every field; everything else keeps only the
 * fields the project references plus required and identity fields. Capped at
 * `maxObjects` in queue order. Objects past the cap or not createable are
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
  usage: Pick<ProjectUsage, 'customObjects' | 'standardObjects' | 'definedObjects' | 'fieldsInUse'> &
    Partial<Pick<ProjectUsage, 'localFields' | 'localNameTypes'>>,
  maxObjects: number,
  logger: ILogger,
  signal?: AbortSignal
): Promise<SeedObject[]> {
  // Nothing may be seeded: no describes, and no cap warning for a deliberate zero.
  if (maxObjects <= 0) return [];
  const lowered = (names: string[]): string[] => names.map(n => n.toLowerCase());
  const defined = new Set(lowered(usage.definedObjects));
  const describes = new Map<string, DescribeSObjectLike>();
  const local = new Map<string, SeedObject>();
  const tried = new Set<string>();
  let queue = [...new Set(lowered([...usage.customObjects, ...usage.standardObjects]))];
  const projectObjects = new Set(queue);
  const built = (): number => describes.size + local.size;
  // Required parents pulled in from the org: exempt from `maxObjects`, still bounded by the describe budget.
  const pulled = new Set<string>();
  const budget = Math.ceil(maxObjects * DESCRIBE_BUDGET_FACTOR);
  let budgetHit = false;

  const drain = async (): Promise<void> => {
    while (queue.length > 0) {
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
      const results = await Promise.allSettled(
        wave.map(name => connection.describe(name) as unknown as Promise<DescribeSObjectLike>)
      );
      results.forEach((result, i) => {
        const name = wave[i];
        if (result.status === 'rejected') {
          // Only objects the project defines get a source-built schema; others (e.g. an uninstalled
          // `ns__Thing__c`) have nothing to build from and are skipped.
          if (seedObjectKind(name) === 'custom' && defined.has(name)) {
            logger.warn(
              `Describe failed for ${name} (${messageOf(result.reason)}); using a schema built from project source`
            );
            local.set(
              name,
              localSeedObject(
                name,
                fieldsFor(usage.fieldsInUse, name),
                localFor(usage.localFields, name),
                usage.localNameTypes?.get(name)
              )
            );
          } else {
            logger.warn(`Skipping ${name}: describe failed: ${messageOf(result.reason)}`);
          }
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
        const present = new Set([...describes.keys(), ...local.keys(), ...queue]);
        for (const parent of requiredParents(result.value, present)) {
          if (tried.has(parent)) continue;
          if (queue.includes(parent)) continue;
          queue.push(parent);
          if (!projectObjects.has(parent)) pulled.add(parent);
        }
      });
    }
  };
  await drain();
  // A required polymorphic lookup whose chosen target was never described (failed, not createable, cut by
  // the budget) may have other `referenceTo` candidates: try those once so the child is not dropped needlessly.
  if (!signal?.aborted) {
    const alternates = new Set<string>();
    const described = new Set([...describes.keys(), ...local.keys()]);
    for (const d of describes.values()) {
      for (const f of d.fields) {
        const required = !f.nillable && !f.defaultedOnCreate;
        if (f.type !== 'reference' || !f.createable || !required || f.name === 'OwnerId') continue;
        const targets = (f.referenceTo ?? []).map(t => t.toLowerCase());
        if (targets.length < 2 || targets.some(t => described.has(t))) continue;
        const next = targets.find(t => !tried.has(t) && !queue.includes(t) && seedObjectKind(t) !== 'excluded');
        if (next) alternates.add(next);
      }
    }
    if (alternates.size > 0) {
      for (const a of alternates) {
        queue.push(a);
        pulled.add(a);
      }
      await drain();
    }
  }
  if (budgetHit) {
    logger.warn(
      `Seed describe budget (${budget} = ${DESCRIBE_BUDGET_FACTOR} x maxObjects ${maxObjects}) reached after ${tried.size} describes; not describing: ${queue.filter(n => !tried.has(n)).join(', ')}`
    );
  } else if (!signal?.aborted) {
    const left = queue.filter(n => !tried.has(n));
    if (left.length > 0) logger.warn(`Seed object cap (${maxObjects}) reached; not seeding: ${left.join(', ')}`);
  }

  const seedSet = new Set([...describes.keys(), ...local.keys()]);
  const described = [...describes].map(([key, d]) => {
    // Objects the project defines keep every field; the rest only what the project uses.
    const all = seedObjectKind(d.name) === 'custom' && defined.has(key);
    return toSeedObject(d, seedSet, all ? undefined : fieldsFor(usage.fieldsInUse, key));
  });
  return [...described, ...local.values()];
}

const fieldsFor = (map: ReadonlyMap<string, ReadonlySet<string>>, name: string): ReadonlySet<string> => {
  const out = new Set<string>();
  for (const [key, fields] of map) {
    if (key.toLowerCase() === name) fields.forEach(f => out.add(f.toLowerCase()));
  }
  return out;
};

const localFor = (
  map: ReadonlyMap<string, ReadonlyMap<string, LocalFieldDef>> | undefined,
  name: string
): ReadonlyMap<string, LocalFieldDef> | undefined => {
  for (const [key, fields] of map ?? []) if (key.toLowerCase() === name) return fields;
  return undefined;
};
