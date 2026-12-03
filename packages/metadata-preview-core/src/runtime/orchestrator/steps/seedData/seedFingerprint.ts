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

/**
 * CRLF -> LF, whitespace runs collapsed, trimmed. Text inside a string literal ('...' or "...",
 * backslash escapes) is kept as written, so a rule that only changes spacing inside a literal
 * changes the fingerprint.
 */
const normalizeFormula = (formula: string): string => {
  const text = formula.replace(/\r\n/g, '\n');
  let out = '';
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\' && i + 1 < text.length) out += text[++i];
      else if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (/\s/.test(c)) {
      if (!out.endsWith(' ')) out += ' ';
    } else out += c;
  }
  return out.trim();
};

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

/** Record types by developer name (ids differ per org) with their allowed picklist values, sorted. */
const recordTypesOf = (object: SeedObject): string[] =>
  (object.recordTypeIds ?? [])
    .map(id =>
      stableStringify({
        developerName: object.recordTypeNames?.[id] ?? '',
        picklists: object.recordTypePicklists?.[id]
      })
    )
    .sort();

function hashedField(f: SeedField): Record<string, unknown> {
  return {
    name: f.name,
    // string, combobox and encryptedstring all map to kind 'string' on purpose: the generator makes
    // the same data for them, so a change between them needs no re-seed.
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
    recordTypes: recordTypesOf(object),
    userReferences: sorted(object.userReferences),
    recordsPerObject: RECORDS_PER_OBJECT,
    locale: input.locale,
    validationRules: rules
  };
  return `v${SEED_SCHEMA_VERSION}:${stableStringify(body)}`;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/**
 * 64-bit FNV-1a of {@link canonicalSeedString} as 16 hex chars. Pure TS (no node:crypto), so
 * core stays host-agnostic. Each UTF-16 code unit is fed as two bytes, low then high. A change
 * detector, not a security hash.
 */
export function computeSeedFingerprint(object: SeedObject, input: FingerprintInput): string {
  const text = canonicalSeedString(object, input);
  let hash = FNV_OFFSET;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    hash = ((hash ^ BigInt(unit & 0xff)) * FNV_PRIME) & MASK_64;
    hash = ((hash ^ BigInt(unit >> 8)) * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}
