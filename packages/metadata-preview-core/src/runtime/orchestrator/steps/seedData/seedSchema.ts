import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { SeedField, SeedFieldKind, SeedObject, SeedReference } from './seedTypes';
import { ProjectUsage, seedObjectKind } from './seedUsage';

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

/** Bit `i` of a describe `validFor` bitmap (most significant bit first). */
const validForBit = (bitmap: string, i: number): boolean => {
  const bytes = Buffer.from(bitmap, 'base64');
  return i >> 3 < bytes.length && (bytes[i >> 3] & (0x80 >> (i % 8))) !== 0;
};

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
    if (p.active) rules[p.value] = p.validFor ? controllerValues.filter((_, i) => validForBit(p.validFor!, i)) : [];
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
 * Map a describe to a {@link SeedObject}. Keeps only fields the user can set on
 * insert. A reference is kept only when it points at an object in `seedSet`
 * (polymorphic lookups use the first target that is in the set). User lookups
 * and assignable record types are kept separately: they resolve per org at
 * write time, never through the generator.
 *
 * `fieldsInUse` (lowercased API names) narrows the fields to what the project
 * uses: a field is kept if it's in the set, required, or an identity field
 * (Name, Subject, ...). Used for standard objects, which have dozens of fields
 * the user never touches. Omit it to keep every field.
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

  for (const f of describe.fields) {
    const lower = f.name.toLowerCase();
    // Formula, auto-number, system and compound-parent fields are never writable.
    if (f.calculated || f.autoNumber || COMPOUND_TYPES.has(f.type) || derived.has(f.name)) continue;
    if (!f.createable) continue;
    const required = !f.nillable && !f.defaultedOnCreate;
    if (fieldsInUse && !required && !fieldsInUse.has(lower) && !IDENTITY_FIELDS.has(lower)) continue;

    if (f.type === 'reference') {
      const target = (f.referenceTo ?? []).find(t => seedSet.has(t));
      if (target) references.push({ field: f.name, target, required });
      // OwnerId defaults to the running user; other User lookups point at the preview user.
      else if (f.referenceTo?.includes('User') && f.name !== 'OwnerId') userReferences.push(f.name);
      continue;
    }

    const kind = KIND_BY_DESCRIBE_TYPE[f.type];
    if (!kind) continue;

    const field: SeedField = { name: f.name, label: f.label, kind, required };
    if (f.length) field.length = f.length;
    if (f.precision) field.precision = f.precision;
    if (f.scale !== undefined && (kind === 'double' || kind === 'currency' || kind === 'percent')) {
      field.scale = f.scale;
    }
    if (kind === 'picklist' || kind === 'multipicklist') {
      field.picklistValues = (f.picklistValues ?? []).filter(p => p.active).map(p => p.value);
      // A picklist with no active values can't be filled validly; let the org default it.
      if (field.picklistValues.length === 0) continue;
      const validFor = dependency(f, byName);
      if (validFor) Object.assign(field, { controller: f.controllerName!, validFor });
    }
    if (kind === 'textarea' && (f.extraTypeInfo === 'richtextarea' || f.htmlFormatted)) field.richText = true;
    if (f.unique || f.externalId) field.unique = true;
    fields.push(field);
  }

  const recordTypeIds = (describe.recordTypeInfos ?? [])
    .filter(rt => rt.available && !rt.master && rt.active !== false)
    .map(rt => rt.recordTypeId);
  return { name: describe.name, label: describe.label, fields, references, userReferences, recordTypeIds };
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
 * - every pulled parent counts toward the `maxObjects` cap.
 * A custom parent the org cannot describe falls back to the schema built from
 * project source (see {@link localSeedObject}).
 */
function requiredParents(describe: DescribeSObjectLike): string[] {
  const out: string[] = [];
  for (const f of describe.fields) {
    if (f.type !== 'reference' || !f.createable) continue;
    const required = !f.nillable && !f.defaultedOnCreate;
    const target = f.referenceTo?.[0];
    if (!required || !target) continue;
    if (seedObjectKind(target) !== 'excluded') out.push(target);
  }
  return out;
}

/** Length of the Name field in the source-built fallback schema. */
const LOCAL_NAME_LENGTH = 80;
const LOCAL_TEXT_LENGTH = 255;

/**
 * Fallback schema for a custom object the preview org could not describe
 * (not found by describe, e.g. not deployed yet). Built only from project
 * source, with no further org calls: a required `Name` plus the custom fields
 * the project references, as plain text. No lookups: their targets are unknown.
 */
export function localSeedObject(name: string, fieldsInUse: ReadonlySet<string> = new Set()): SeedObject {
  const fields: SeedField[] = [
    { name: 'Name', label: 'Name', kind: 'string', required: true, length: LOCAL_NAME_LENGTH }
  ];
  for (const lower of [...fieldsInUse].sort()) {
    // Lowercased in `fieldsInUse`; only custom fields are safe to write blind.
    if (!lower.endsWith('__c')) continue;
    fields.push({ name: lower, label: lower, kind: 'string', required: false, length: LOCAL_TEXT_LENGTH });
  }
  return { name, label: name, fields, references: [] };
}

/**
 * Describe the objects on the preview org and return them as
 * {@link SeedObject}s, in waves of parallel describes.
 *
 * Seeds the objects the project defines or references (custom first, then
 * referenced standard objects) plus the required parents of whatever was
 * described (see {@link requiredParents} for the minimal pull: describe only,
 * required lookups only, no setup objects, counted in the cap). Never
 * enumerates org objects. A custom object that describe cannot find falls back
 * to the source-built {@link localSeedObject}; a standard one is skipped.
 * Objects the project defines keep every field; everything else keeps only the
 * fields the project references plus required and identity fields. Capped at
 * `maxObjects` in queue order. Objects past the cap or not createable are
 * dropped with a log.
 */
export async function buildSeedObjects(
  connection: Connection,
  usage: Pick<ProjectUsage, 'customObjects' | 'standardObjects' | 'definedObjects' | 'fieldsInUse'>,
  maxObjects: number,
  logger: ILogger
): Promise<SeedObject[]> {
  const defined = new Set(usage.definedObjects);
  const describes = new Map<string, DescribeSObjectLike>();
  const local = new Map<string, SeedObject>();
  const tried = new Set<string>();
  let queue = [...new Set([...usage.customObjects, ...usage.standardObjects])];
  const built = (): number => describes.size + local.size;

  while (queue.length > 0 && built() < maxObjects) {
    const wave = queue.filter(n => !tried.has(n)).slice(0, Math.min(DESCRIBE_CONCURRENCY, maxObjects - built()));
    queue = queue.filter(n => !wave.includes(n) && !tried.has(n));
    wave.forEach(n => tried.add(n));
    const results = await Promise.allSettled(
      wave.map(name => connection.describe(name) as unknown as Promise<DescribeSObjectLike>)
    );
    results.forEach((result, i) => {
      const name = wave[i];
      if (result.status === 'rejected') {
        if (seedObjectKind(name) === 'custom') {
          logger.warn(
            `Describe failed for ${name} (${messageOf(result.reason)}); using a schema built from project source`
          );
          local.set(name, localSeedObject(name, fieldsFor(usage.fieldsInUse, name)));
        } else {
          logger.warn(`Skipping ${name}: describe failed: ${messageOf(result.reason)}`);
        }
        return;
      }
      if (!result.value.createable) {
        logger.info(`Skipping ${name}: not createable`);
        return;
      }
      describes.set(name, result.value);
      for (const parent of requiredParents(result.value)) {
        if (!tried.has(parent) && !queue.includes(parent)) queue.push(parent);
      }
    });
  }
  if (queue.length > 0) {
    logger.warn(`Seed object cap (${maxObjects}) reached; not seeding: ${queue.join(', ')}`);
  }

  const seedSet = new Set([...describes.keys(), ...local.keys()]);
  const described = [...describes.values()].map(d => {
    // Objects the project defines keep every field; the rest only what the project uses.
    const all = seedObjectKind(d.name) === 'custom' && defined.has(d.name);
    return toSeedObject(d, seedSet, all ? undefined : fieldsFor(usage.fieldsInUse, d.name));
  });
  return [...described, ...local.values()];
}

const fieldsFor = (map: ReadonlyMap<string, ReadonlySet<string>>, name: string): ReadonlySet<string> =>
  map.get(name) ?? new Set();
