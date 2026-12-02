import { createHash } from 'node:crypto';
import type { LocalValidationRule } from './seedUsageExtractors';
import { RECORDS_PER_OBJECT, SeedField, SeedObject } from './seedTypes';

/**
 * Bump when a generator or plan format change would change the records produced
 * for the same schema, so stored plans are regenerated.
 */
export const SEED_SCHEMA_VERSION = 1;

export interface FingerprintInput {
  /** Locale the data is generated in. */
  locale: string;
  /** Local validation rules of this object (from `.validationRule-meta.xml`). */
  validationRules?: readonly LocalValidationRule[];
}

/** CRLF -> LF, whitespace runs collapsed, trimmed. */
const normalizeFormula = (formula: string): string => formula.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();

/** JSON with object keys sorted at every level; arrays keep their order. undefined values are dropped. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(v => stableStringify(v === undefined ? null : v)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sorted = (values: readonly string[] | undefined): string[] => [...(values ?? [])].sort();

function hashedField(f: SeedField): Record<string, unknown> {
  return {
    name: f.name,
    kind: f.kind,
    required: f.required,
    length: f.length,
    precision: f.precision,
    scale: f.scale,
    unique: f.unique,
    richText: f.richText,
    // Order kept: the first value is the required fallback.
    picklistValues: f.picklistValues,
    controller: f.controller,
    validFor: f.validFor
      ? Object.fromEntries(Object.entries(f.validFor).map(([value, controllers]) => [value, sorted(controllers)]))
      : undefined
  };
}

/** The canonical string that is hashed. Exposed for tests. */
export function canonicalSeedString(object: SeedObject, input: FingerprintInput): string {
  const fields = [...object.fields].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const rules = (input.validationRules ?? [])
    .map(r => ({
      active: r.active,
      errorConditionFormula: normalizeFormula(r.errorConditionFormula),
      errorDisplayField: r.errorDisplayField
    }))
    .map(r => stableStringify(r))
    .sort();
  const body = {
    name: object.name,
    label: object.label,
    fields: fields.map(hashedField),
    references: [...object.references].sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0)),
    recordTypeIds: sorted(object.recordTypeIds),
    userReferences: sorted(object.userReferences),
    recordsPerObject: RECORDS_PER_OBJECT,
    locale: input.locale,
    validationRules: rules
  };
  return `v${SEED_SCHEMA_VERSION}:${stableStringify(body)}`;
}

/** sha256 hex of {@link canonicalSeedString}. */
export const computeSeedFingerprint = (object: SeedObject, input: FingerprintInput): string =>
  createHash('sha256').update(canonicalSeedString(object, input)).digest('hex');
