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
  /** Three-character id prefix from describe; stored record ids are checked against it. */
  keyPrefix?: string;
  fields: SeedField[];
  references: SeedReference[];
  /** User lookups (not OwnerId), set to the preview user at write time. */
  userReferences?: string[];
  /** Assignable record type ids from describe; records round-robin over them at write time. */
  recordTypeIds?: string[];
  /** Per record type id, per picklist field: the values that record type allows (describe order). Missing entry: all values. */
  recordTypePicklists?: Record<string, Record<string, string[]>>;
  /** Record type id to its developer name (describe). Org independent, so the fingerprint uses it instead of the ids. */
  recordTypeNames?: Record<string, string>;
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

/** An object left out of a run, with the reason (for logs). */
export interface SkippedObject {
  object: string;
  reason: string;
}
