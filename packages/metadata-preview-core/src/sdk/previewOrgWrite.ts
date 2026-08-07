/**
 * Public data-seeding surface for the live preview org.
 *
 * These types keep the host/agent-facing write API decoupled from the
 * underlying jsforce DML types (mirroring how {@link ./orgContext}'s
 * `SObjectRecord` shadows the jsforce record type), so consumers of
 * `@salesforce/metadata-preview-core` don't take a transitive dependency on
 * `@jsforce/jsforce-node` just to call `writeToPreviewOrg`.
 */

/**
 * A record to write. Field API names → values (e.g.
 * `{ Name: 'Acme', Industry: 'Technology' }`). Intentionally loose because the
 * SObject and its fields are only known at the call site.
 *
 * The presence of an `Id` decides the DML: records carrying an `Id` are UPSERTED
 * (updated in place, keyed on that `Id`) and records without one are INSERTED —
 * see {@link ./orgManager}'s `writeToPreviewOrg`.
 */
export type SObjectInput = Record<string, unknown>;

/**
 * Per-record outcome of a write, one entry per input record in the same order.
 * Discriminated on `success` so callers branch without inspecting `errors`.
 *
 * `retried` is set when the record initially failed and the tool re-attempted
 * the insert once automatically; the `success`/`errors` reflect that second
 * attempt's outcome. Absent (falsy) means the record succeeded on the first try.
 */
export type PreviewOrgWriteResult =
  | { success: true; id: string; retried?: boolean }
  | { success: false; errors: PreviewOrgWriteError[]; retried?: boolean };

/**
 * The result of a {@link ./orgManager}'s `writeToPreviewOrg` call: the id of the
 * live preview org the records were written to, plus a per-type map of one
 * {@link PreviewOrgWriteResult} per input record (in input order). The `orgId`
 * lets a caller correlate the write with a specific preview org (e.g. to build a
 * record URL) without a second round-trip.
 */
export type PreviewOrgWriteResponse = {
  orgId: string;
  records: Record<string, PreviewOrgWriteResult[]>;
};

/** A single field/row error returned by the platform for a failed write. */
export type PreviewOrgWriteError = {
  /** Server error code (e.g. `REQUIRED_FIELD_MISSING`), when provided. */
  statusCode?: string;
  message: string;
  /** Offending field API names, when the platform attributes the error. */
  fields?: string[];
};
