/**
 * Field kinds the seeder knows how to generate and coerce. Anything a describe
 * reports outside this set (id, base64, compound address/location, encrypted
 * text, ...) is left for the org to default.
 */
export type SeedFieldKind =
  | 'string'
  | 'textarea'
  | 'picklist'
  | 'multipicklist'
  | 'email'
  | 'phone'
  | 'url'
  | 'date'
  | 'datetime'
  | 'time'
  | 'int'
  | 'double'
  | 'currency'
  | 'percent'
  | 'boolean';

/** A scalar field the generator fills in. */
export interface SeedField {
  name: string;
  label: string;
  kind: SeedFieldKind;
  /** Must be present on insert (not nillable and not defaulted by the org). */
  required: boolean;
  /** Max length for text kinds. */
  length?: number;
  /** Total digits for numeric kinds. */
  precision?: number;
  /** Fraction digits for numeric kinds. */
  scale?: number;
  /** Active picklist values, in describe order. */
  picklistValues?: string[];
  /** Unique or external-id field; used as a dedupe key. */
  unique?: boolean;
  /** Rich text area: filled with HTML. */
  richText?: boolean;
  /** Dependent picklist: the controlling field (picklist or checkbox). */
  controller?: string;
  /** Dependent picklist: value -> controller values it's valid for (`'true'`/`'false'` for a checkbox). */
  validFor?: Record<string, string[]>;
}

/**
 * A lookup / master-detail from this object to another seeded object. The
 * generator never fills these; the writer wires them to real ids after the parent is in.
 */
export interface SeedReference {
  field: string;
  target: string;
  required: boolean;
}

/** One object to seed, built from the preview org's describe. */
export interface SeedObject {
  name: string;
  label: string;
  fields: SeedField[];
  references: SeedReference[];
  /** User lookups (not OwnerId), set to the preview user at write time. */
  userReferences?: string[];
  /** Assignable record type ids from describe; records round-robin over them at write time. */
  recordTypeIds?: string[];
}

/** A generated record: field API name to value. */
export type SeedRecord = Record<string, unknown>;

/** Records generated per seeded object. Fixed; not configurable. */
export const RECORDS_PER_OBJECT = 6;

/**
 * Default cap on objects described and seeded in one run. Required parents
 * pulled in from the org (describe only, required lookups only, never setup
 * objects) are exempt from it; they count toward the describe budget.
 */
export const DEFAULT_MAX_OBJECTS = 200;

/**
 * Outcome of a seed run, reported on the step result as `data.status`. The step
 * always succeeds (it never blocks a preview); this carries what really happened.
 *   seeded  - at least one record inserted, none failed
 *   partial - some inserted, some failed
 *   failed  - nothing inserted and something failed, or the step threw
 *   skipped - nothing to seed (or nothing was written)
 */
export type SeedStatus = 'seeded' | 'partial' | 'failed' | 'skipped';

export const isSeedStatus = (value: unknown): value is SeedStatus =>
  value === 'seeded' || value === 'partial' || value === 'failed' || value === 'skipped';
