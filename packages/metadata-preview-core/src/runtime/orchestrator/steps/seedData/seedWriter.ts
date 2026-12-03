import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { SeedPlan } from './seedPlanner';
import { SeedObject, SeedRecord, SeedReference } from './seedTypes';

/** sObject Collections ceiling per call. */
const CHUNK_SIZE = 200;

type SaveError = { statusCode?: string; errorCode?: string; message?: string; fields?: string[] };
type SaveResultLike = { success: boolean; id?: string; errors?: Array<SaveError | string> };

/** Share of records that get an optional lookup set. */
export const OPTIONAL_LOOKUP_FILL_RATIO = 0.7;

/** A record the org accepted: its id and the values that were sent. */
export interface InsertedRecord {
  id: string;
  values: SeedRecord;
}

/** What one object's write did. */
export interface SeedWriteResult {
  object: string;
  inserted: number;
  failed: number;
  /** Ids of the inserted records, in insert order. */
  ids: string[];
  /** The inserted records with the values sent (lookups and record type included). */
  records: InsertedRecord[];
  /** First failure text, for the log. */
  firstError?: string;
  /** Why the object was not written at all (an org-wide limit stopped the run). Its rows count as failed. */
  skipped?: string;
  /**
   * Successful row UPDATES in the second pass: one per record per deferred field, so an object
   * with two deferred fields and 10 records counts up to 20. Not distinct lookups or rows.
   * Absent when the pass did nothing for this object.
   */
  linked?: number;
  /** Failed row UPDATES in the second pass (same unit as `linked`). Not counted in `failed`. */
  linkFailed?: number;
}

export interface WriteOptions {
  /** Preview user; every User lookup points at it. */
  userId?: string;
  /** Share of records that get an optional lookup set, 0..1. Default {@link OPTIONAL_LOOKUP_FILL_RATIO}. */
  optionalLookupFillRatio?: number;
  /**
   * Called right after each object's inserts finish (only when at least one row went in),
   * also when the run was stopped part way, so rows already inserted reach the plan file.
   */
  onObjectWritten?: (result: SeedWriteResult) => void | Promise<void>;
  /** Checked before each object and each chunk; on abort the writer stops and returns the partial results. */
  signal?: AbortSignal;
  /**
   * Fresh values for the named fields of one row, used to retry rows the org rejected with
   * INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST (picklist fields) or DUPLICATE_VALUE (the duplicated
   * fields). Without it, those rows are not retried.
   */
  regenerate?: (object: SeedObject, row: SeedRecord, fields: string[]) => SeedRecord;
  /** Injectable for tests. */
  random?: () => number;
}

/** Retries per row for a rejected restricted picklist value. */
export const MAX_PICKLIST_RETRIES = 2;
const PICKLIST_ERROR = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';
const DUPLICATE_ERROR = 'DUPLICATE_VALUE';
const REQUIRED_MISSING = 'REQUIRED_FIELD_MISSING';
const FILTER_ERROR = 'FIELD_FILTER_VALIDATION_EXCEPTION';
const DEGRADE_CODES = [REQUIRED_MISSING, FILTER_ERROR];
/** Org-wide limits: more writes would fail the same way (or, for the daily request limit, can't succeed). */
const LIMIT_CODES = ['STORAGE_LIMIT_EXCEEDED', 'REQUEST_LIMIT_EXCEEDED', 'TOTAL_REQUESTS_LIMIT_EXCEEDED'];
const NO_RESULT = 'no result returned';

const limitCodeOf = (result: SaveResultLike): string | undefined => {
  for (const e of result.errors ?? []) {
    const code = typeof e === 'string' ? e : (e.statusCode ?? e.errorCode);
    const hit = LIMIT_CODES.find(c => code === c || (typeof e === 'string' && e.includes(c)));
    if (hit) return hit;
  }
  return undefined;
};

/** A thrown error (e.g. a jsforce REQUEST_LIMIT_EXCEEDED response) that names a limit code. */
const limitCodeOfThrown = (error: unknown): string | undefined => {
  const code = (error as { errorCode?: string; name?: string } | undefined)?.errorCode;
  const text = `${code ?? ''} ${(error as { name?: string })?.name ?? ''} ${messageOf(error)}`;
  return LIMIT_CODES.find(c => text.includes(c));
};

function errorText(result: SaveResultLike): string {
  const first = result.errors?.[0];
  if (!first) return 'unknown error';
  if (typeof first === 'string') return first;
  const code = first.statusCode ?? first.errorCode;
  const fields = first.fields?.length ? ` [${first.fields.join(', ')}]` : '';
  return `${code ? `${code}: ` : ''}${first.message ?? 'unknown error'}${fields}`;
}

const isPicklistError = (result: SaveResultLike): boolean =>
  result.errors?.some(e => typeof e !== 'string' && (e.statusCode ?? e.errorCode) === PICKLIST_ERROR) ?? false;

/** The picklist fields the org named in the error, kept to ones the object has; all of its picklists if none named. */
function picklistFields(result: SaveResultLike, object: SeedObject): string[] {
  const picklists = object.fields.filter(f => f.kind === 'picklist' || f.kind === 'multipicklist').map(f => f.name);
  const named = result.errors?.flatMap(e => (typeof e === 'string' ? [] : (e.fields ?? []))) ?? [];
  const hit = picklists.filter(n => named.includes(n));
  return hit.length > 0 ? hit : picklists;
}

/** The object's fields the org named in a DUPLICATE_VALUE error; empty when it named none we know. */
function duplicateFields(result: SaveResultLike, object: SeedObject): string[] {
  const named = (result.errors ?? []).flatMap(e =>
    typeof e !== 'string' && (e.statusCode ?? e.errorCode) === DUPLICATE_ERROR ? (e.fields ?? []) : []
  );
  return object.fields.map(f => f.name).filter(n => named.includes(n));
}

/** Errors with a degradable code that name at least one field. */
const degradeErrors = (result: SaveResultLike): SaveError[] =>
  (result.errors ?? []).filter(
    (e): e is SaveError =>
      typeof e !== 'string' && DEGRADE_CODES.includes(e.statusCode ?? e.errorCode ?? '') && !!e.fields?.length
  );

/** True when `patch` sets at least one field to a value the row does not already have. */
const changesRow = (row: SeedRecord, patch: SeedRecord): boolean => Object.keys(patch).some(k => patch[k] !== row[k]);

/**
 * A new row for a rejected row, or undefined when nothing can change (no retry).
 * - REQUIRED_FIELD_MISSING: a planned ref gets a parent id; a known field is regenerated.
 * - FIELD_FILTER_VALIDATION_EXCEPTION: an optional ref is dropped.
 */
function degrade(
  row: SeedRecord,
  result: SaveResultLike,
  object: SeedObject,
  refs: SeedReference[],
  ids: ReadonlyMap<string, string[]>,
  options: WriteOptions
): SeedRecord | undefined {
  const next: SeedRecord = { ...row };
  let changed = false;
  for (const error of degradeErrors(result)) {
    const code = error.statusCode ?? error.errorCode;
    for (const name of error.fields ?? []) {
      const ref = refs.find(r => r.field === name);
      const field = object.fields.find(f => f.name === name);
      const regenerate = (): void => {
        if (!field || !options.regenerate) return;
        const patch = options.regenerate(object, next, [name]);
        if (!changesRow(next, patch)) return;
        Object.assign(next, patch);
        changed = true;
      };
      if (code === REQUIRED_MISSING) {
        const parents = ref ? (ids.get(ref.target) ?? []) : [];
        if (parents.length > 0) {
          next[name] = parents[Math.floor((options.random ?? Math.random)() * parents.length)];
          changed = true;
        } else regenerate();
      } else if (ref && !ref.required) {
        delete next[name];
        changed = true;
      }
    }
  }
  return changed ? next : undefined;
}

/** Fields to regenerate for a rejected row. */
const retryFields = (result: SaveResultLike, object: SeedObject): string[] =>
  isPicklistError(result) ? picklistFields(result, object) : duplicateFields(result, object);

async function update(
  connection: Connection,
  name: string,
  rows: Array<SeedRecord & { Id: string }>
): Promise<SaveResultLike[]> {
  const res = (await connection.sobject(name).update(rows, { allOrNone: false })) as unknown;
  return Array.isArray(res) ? (res as SaveResultLike[]) : [res as SaveResultLike];
}

async function create(connection: Connection, name: string, rows: SeedRecord[]): Promise<SaveResultLike[]> {
  const res = (await connection.sobject(name).create(rows, { allOrNone: false })) as unknown;
  return Array.isArray(res) ? (res as SaveResultLike[]) : [res as SaveResultLike];
}

/**
 * Insert every object's records into the preview org, in plan order so each
 * parent's ids exist before its children pick from them.
 *
 * - Required lookups round-robin over the parent ids, so every parent gets
 *   children; a row whose required parent has no id fails.
 * - Optional lookups point at a random parent at `optionalLookupFillRatio` (default 0.7).
 * - User lookups get the preview user; record types round-robin over the
 *   assignable ones.
 * - Rows are saved with `allOrNone: false`, so one bad row doesn't sink the rest.
 * - A row rejected for a restricted picklist value is retried up to {@link MAX_PICKLIST_RETRIES}
 *   times with fresh values from `options.regenerate`; only that row is resent.
 *   A row rejected as DUPLICATE_VALUE on known fields gets fresh values for just those fields, once.
 *   A row rejected as REQUIRED_FIELD_MISSING or FIELD_FILTER_VALIDATION_EXCEPTION
 *   on named fields is changed (see `degrade`) and resent, within
 *   the same retry budget.
 *
 * After the inserts, the optional lookups the planner deferred are set by updating the created rows.
 *
 * Returns, per object, the inserted ids and the records with the values sent.
 * Logs one line per object, and its first error as text.
 *
 * An org-wide limit (storage or request limit) stops all remaining writes: the objects not yet
 * written come back with `skipped` set and their rows counted as failed. Retries stop too.
 *
 * `options.signal` stops the run between objects, chunks and retries; the partial
 * results so far are returned (an in-flight insert call is not interrupted).
 * `onObjectWritten` still fires for the object that was being written when the run stopped.
 * A create call that throws counts all its rows as failed, though they may exist in the org.
 */
export async function writeSeedRecords(
  connection: Connection,
  plan: SeedPlan,
  objects: ReadonlyMap<string, SeedObject>,
  records: ReadonlyMap<string, SeedRecord[]>,
  options: WriteOptions,
  logger: ILogger
): Promise<SeedWriteResult[]> {
  const random = options.random ?? Math.random;
  const fillRatio = options.optionalLookupFillRatio ?? OPTIONAL_LOOKUP_FILL_RATIO;
  const ids = new Map<string, string[]>();
  const results: SeedWriteResult[] = [];
  // Set when the org reports an org-wide limit: every remaining object is skipped.
  let limitHit: string | undefined;

  for (const name of plan.order) {
    if (options.signal?.aborted) break;
    const object = objects.get(name);
    const generated = records.get(name) ?? [];
    if (!object || generated.length === 0) continue;

    const result: SeedWriteResult = { object: name, inserted: 0, failed: 0, ids: [], records: [] };
    const fail = (message: string): void => {
      result.failed++;
      result.firstError ??= message;
    };
    if (limitHit) {
      result.failed = generated.length;
      result.skipped = `Skipped: ${limitHit}`;
      results.push(result);
      logger.warn(`Seed ${name} skipped: ${limitHit}`);
      continue;
    }
    const recordTypes = object.recordTypeIds ?? [];
    const rows: SeedRecord[] = [];

    const refs = plan.insertReferences.get(name) ?? [];
    // A degradable error that names a field we know: a planned ref or one of the object's fields.
    const degradable = (r: SaveResultLike): boolean =>
      degradeErrors(r).some(e =>
        e.fields?.some(n => refs.some(ref => ref.field === n) || object.fields.some(f => f.name === n))
      );
    // Does not depend on the row: a required parent with no ids fails every row once.
    const missing = refs.find(ref => ref.required && (ids.get(ref.target) ?? []).length === 0);
    if (missing) {
      for (let i = 0; i < generated.length; i++) fail(`No ${missing.target} record to link ${missing.field} to`);
    } else {
      for (const [i, values] of generated.entries()) {
        const row: SeedRecord = { ...values };
        for (const field of object.userReferences ?? []) if (options.userId) row[field] = options.userId;
        // Record type and required-parent rotation both use i % n, so they move in lockstep
        // (with 2 record types and 2 parents, each parent only pairs with one type). Accepted
        // for preview data: plain round-robin guarantees every parent gets children.
        // Revisit if the combinations matter.
        if (recordTypes.length > 0) row.RecordTypeId = recordTypes[i % recordTypes.length];
        for (const ref of refs) {
          const parents = ids.get(ref.target) ?? [];
          if (parents.length === 0) continue;
          if (ref.required) row[ref.field] = parents[i % parents.length];
          else if (random() < fillRatio) row[ref.field] = parents[Math.floor(random() * parents.length)];
        }
        rows.push(row);
      }
    }

    for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
      if (options.signal?.aborted || limitHit) break;
      const chunk = rows.slice(start, start + CHUNK_SIZE);
      const accept = (id: string, values: SeedRecord): void => {
        result.inserted++;
        result.ids.push(id);
        result.records.push({ id, values });
      };
      // Rows rejected for a restricted picklist value or a duplicate, with the result that said so.
      let pending: Array<{ row: SeedRecord; error: SaveResultLike }> = [];
      try {
        const saved = await create(connection, name, chunk);
        saved.forEach((r, i) => {
          if (i >= chunk.length) return;
          limitHit ??= limitCodeOf(r);
          if (r.success && r.id) accept(r.id, chunk[i]);
          else if (
            (options.regenerate && (isPicklistError(r) || duplicateFields(r, object).length > 0)) ||
            degradable(r)
          )
            pending.push({ row: chunk[i], error: r });
          else fail(errorText(r));
        });
        // The org returned fewer results than rows sent: the rest are not known to be saved.
        for (let i = saved.length; i < chunk.length; i++) fail(NO_RESULT);
        if (saved.length < chunk.length)
          logger.warn(`Seed ${name}: ${chunk.length - saved.length} row(s) got no result`);
      } catch (error) {
        limitHit ??= limitCodeOfThrown(error);
        for (let i = 0; i < chunk.length; i++) fail(messageOf(error));
      }

      // Retry only the rejected rows, each time with a changed row (new values, a set parent or a
      // dropped optional field). All retry kinds share one budget. Rows the org accepted are never
      // resent, so nothing is created twice. A row that cannot change is not resent.
      for (let attempt = 0; attempt < MAX_PICKLIST_RETRIES && pending.length > 0 && !limitHit; attempt++) {
        if (options.signal?.aborted) break;
        const before: typeof pending = [];
        for (const { row, error } of pending) {
          let next: SeedRecord | undefined;
          if (isPicklistError(error) || duplicateFields(error, object).length > 0) {
            const patch = options.regenerate?.(object, row, retryFields(error, object));
            if (patch && changesRow(row, patch)) next = { ...row, ...patch };
          } else next = degrade(row, error, object, refs, ids, options);
          if (next) before.push({ row: next, error });
          else fail(errorText(error));
        }
        pending = [];
        if (before.length === 0) break;
        const retry = before.map(b => b.row);
        try {
          const saved = await create(connection, name, retry);
          saved.forEach((r, i) => {
            if (i >= retry.length) return;
            limitHit ??= limitCodeOf(r);
            if (r.success && r.id) accept(r.id, retry[i]);
            else if (isPicklistError(r) || degradable(r)) pending.push({ row: retry[i], error: r });
            else fail(errorText(r));
          });
          for (let i = saved.length; i < before.length; i++) fail(NO_RESULT);
          if (saved.length < before.length)
            logger.warn(`Seed ${name}: ${before.length - saved.length} retried row(s) got no result`);
        } catch (error) {
          limitHit ??= limitCodeOfThrown(error);
          for (let i = 0; i < before.length; i++) fail(messageOf(error));
        }
      }
      for (const { error } of pending) fail(errorText(error));
    }
    // Rows never sent because a limit or an abort stopped the loop count as failed, like a skipped object's rows.
    const unsent = rows.length - result.inserted - result.failed;
    if (unsent > 0) {
      result.failed += unsent;
      result.firstError ??= limitHit ? `Skipped: ${limitHit}` : 'Stopped before the row was sent';
    }

    ids.set(name, result.ids);
    results.push(result);
    if (result.inserted > 0) {
      try {
        await options.onObjectWritten?.(result);
      } catch (error) {
        logger.warn(`Seed callback for ${name} failed: ${scrubSecrets(messageOf(error))}`);
      }
    }
    logger.info(`Seeded ${name}: ${result.inserted} inserted, ${result.failed} failed`);
    if (result.firstError) logger.warn(`Seed ${name} first error: ${scrubSecrets(result.firstError)}`);
  }

  if (limitHit) logger.warn(`Seeding stopped: ${limitHit}`);
  else await linkDeferred(connection, plan, ids, results, options, logger);
  return results;
}

/**
 * Second pass: set the optional lookups the planner deferred (they closed a cycle). Runs after all
 * inserts. Each created record gets a target id picked from `ids` by name, rotating over the target's
 * ids; a self lookup chains record i to record i+1 and leaves the last record unset (no wrap-around,
 * so no record points at itself and the chain has no cycle). Best-effort: a missing target is skipped silently,
 * update failures are logged and counted in `linkFailed` (never in `failed`), and nothing throws.
 * Only rows that were created are updated, in chunks of {@link CHUNK_SIZE}, and the run stops on abort.
 */
async function linkDeferred(
  connection: Connection,
  plan: SeedPlan,
  ids: ReadonlyMap<string, string[]>,
  results: SeedWriteResult[],
  options: WriteOptions,
  logger: ILogger
): Promise<void> {
  for (const result of results) {
    const own = ids.get(result.object) ?? [];
    for (const ref of plan.deferred.filter(d => d.object === result.object)) {
      if (options.signal?.aborted) return;
      const targets = ids.get(ref.target) ?? [];
      const self = ref.target === ref.object;
      if (own.length === 0 || targets.length === 0 || (self && targets.length < 2)) continue;
      // Self lookup: a chain i -> i+1; the last row has nothing to point at and is not updated.
      const rows = (self ? own.slice(0, -1) : own).map((id, i) => ({
        Id: id,
        [ref.field]: self ? targets[i + 1] : targets[i % targets.length]
      }));
      let firstError: string | undefined;
      let linkedHere = 0;
      for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
        if (options.signal?.aborted) return;
        const chunk = rows.slice(start, start + CHUNK_SIZE);
        try {
          const saved = await update(connection, ref.object, chunk);
          for (const r of saved) {
            if (r.success) {
              result.linked = (result.linked ?? 0) + 1;
              linkedHere++;
            } else {
              result.linkFailed = (result.linkFailed ?? 0) + 1;
              firstError ??= errorText(r);
            }
          }
        } catch (error) {
          result.linkFailed = (result.linkFailed ?? 0) + chunk.length;
          firstError ??= messageOf(error);
        }
      }
      if (linkedHere > 0) logger.info(`Linked ${linkedHere} ${ref.object}.${ref.field} row(s) to ${ref.target}`);
      if (firstError) logger.warn(`Seed link ${ref.object}.${ref.field} first error: ${scrubSecrets(firstError)}`);
    }
  }
}
