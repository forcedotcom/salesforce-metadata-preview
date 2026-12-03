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

/**
 * Retries per row after the first try, for transient failures (2 attempts total).
 * Kept at one on purpose: every retry re-fires the customer's triggers and flows, and a
 * flow failure we fail to recognise would send the customer another error email.
 */
export const WRITE_RETRIES = 1;
/** Wait before the single transient retry. */
const BASE_DELAY_MS = 500;

/** Error codes that are worth another try. */
const TRANSIENT_CODES = new Set([
  'UNABLE_TO_LOCK_ROW',
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN'
]);
const TRANSIENT_HTTP_RE = /^ERROR_HTTP_5\d\d$/;
const TRANSIENT_TEXT_RE =
  /\b(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN)\b|socket hang up|timed? ?out|UNABLE_TO_LOCK_ROW|REQUEST_LIMIT_EXCEEDED/i;

/** Thrown codes that mean the call never reached the org, so a thrown insert with one of them is safe to resend. */
const CONNECT_TIME_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * True for failures that may succeed on a later try: row locks, API limits, timeouts, network errors, HTTP 5xx.
 * A rejected row is resent on this; a thrown insert is not (see {@link RowOutcome}), because the rows may exist,
 * unless the call never connected ({@link CONNECT_TIME_CODES}).
 */
export const isTransientError = (code: string | undefined, message: string): boolean =>
  (code !== undefined && (TRANSIENT_CODES.has(code) || TRANSIENT_HTTP_RE.test(code))) ||
  TRANSIENT_TEXT_RE.test(message);

/** A record the org accepted: its id and the values that were sent. */
export interface InsertedRecord {
  id: string;
  values: SeedRecord;
}

/** One row the org rejected (or that could not be sent), after retries. */
export interface SeedRowFailure {
  /** Position in the object's generated rows. */
  index: number;
  op: 'insert' | 'update';
  /** Id of the existing record for an update. */
  id?: string;
  code?: string;
  message: string;
}

/** What one object's write did. */
export interface SeedWriteResult {
  object: string;
  inserted: number;
  /** Existing records updated by stored id. */
  updated: number;
  failed: number;
  /** Ids of the written records (updated first, then inserted). */
  ids: string[];
  /** The written records with the values sent (lookups and record type included). */
  records: InsertedRecord[];
  /** Every failed row, with its error code and message. */
  failures: SeedRowFailure[];
  /**
   * Stored ids whose record no longer exists in the org and that were replaced by a fresh insert this run.
   * Their new ids are in `ids` and `records`; the old ones must leave the plan. Absent when none.
   */
  replacedIds?: string[];
  /** First failure text, for the log. */
  firstError?: string;
  firstErrorCode?: string;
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
  /**
   * Set when the second pass ran for this object: the deferred lookups that are not fully set (an update
   * failed, or the target has no ids). Empty when all are. Absent when the pass did not run (nothing to
   * link, or the run was stopped), so a caller keeps whatever it stored.
   */
  pendingLinks?: Array<{ field: string; target: string }>;
}

export interface WriteOptions {
  /** Preview user; every User lookup points at it. */
  userId?: string;
  /** Share of records that get an optional lookup set, 0..1. Default {@link OPTIONAL_LOOKUP_FILL_RATIO}. */
  optionalLookupFillRatio?: number;
  /**
   * Per object, ids of records already in the preview org that this run does not
   * write (kept rows). They stay available to children as lookup targets.
   */
  knownIds?: ReadonlyMap<string, readonly string[]>;
  /**
   * Per object, stored ids to UPDATE: generated row `i` updates `updateIds[i]`
   * when present; rows past the end are inserted. Records are never deleted.
   */
  updateIds?: ReadonlyMap<string, readonly string[]>;
  /** Wait before the single transient retry ({@link WRITE_RETRIES}). Default 500. */
  baseDelayMs?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Objects to leave out of this run, object -> reason. Read before each object, so
   * entries added while the run is going (by `onObjectFailed`) take effect for the
   * objects still to come. Objects already written are never affected.
   */
  skip?: ReadonlyMap<string, string>;
  /** Called after an object that had failed rows; `pending` are the objects still to come, in order. */
  onObjectFailed?: (result: SeedWriteResult, pending: readonly string[]) => void;
  /**
   * Called right after each object's writes finish (only when at least one row was inserted or updated),
   * also when the run was stopped part way, so rows already written reach the plan file.
   */
  onObjectWritten?: (result: SeedWriteResult) => void | Promise<void>;
  /**
   * Objects whose kept rows (not written this run) still need their deferred lookups set, e.g. after a
   * resume top-up or a failed link in an earlier run. They are linked in the second pass next to the written objects.
   */
  relink?: ReadonlySet<string>;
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
/**
 * An update by a stored id that fails with one of these means the record is gone (deleted, or an id the org
 * does not know): the row is inserted fresh and the plan gets the new id.
 */
const DEAD_ID_CODES = new Set(['ENTITY_IS_DELETED', 'INVALID_CROSS_REFERENCE_KEY']);
/** Org-wide limits: more writes would fail the same way (or, for the daily request limit, can't succeed). */
const LIMIT_CODES = ['STORAGE_LIMIT_EXCEEDED', 'REQUEST_LIMIT_EXCEEDED', 'TOTAL_REQUESTS_LIMIT_EXCEEDED'];
const NO_RESULT = 'no result returned';

function errorText(result: SaveResultLike): string {
  const first = result.errors?.[0];
  if (!first) return 'unknown error';
  if (typeof first === 'string') return first;
  const code = first.statusCode ?? first.errorCode;
  const fields = first.fields?.length ? ` [${first.fields.join(', ')}]` : '';
  return `${code ? `${code}: ` : ''}${first.message ?? 'unknown error'}${fields}`;
}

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

/** The error code of a thrown error: `errorCode`, `code`, or a custom `name`. */
export const codeOf = (error: unknown): string | undefined => {
  const e = error as { errorCode?: unknown; code?: unknown; name?: unknown } | undefined;
  for (const c of [e?.errorCode, e?.code]) if (typeof c === 'string' && c) return c;
  return typeof e?.name === 'string' && e.name !== 'Error' ? e.name : undefined;
};

/** Code and raw message of a save result's first error. */
function errorOf(result: SaveResultLike): { code?: string; message: string } {
  const first = result.errors?.[0];
  if (!first) return { message: 'unknown error' };
  if (typeof first === 'string') return { message: first };
  return { code: first.statusCode ?? first.errorCode, message: first.message ?? 'unknown error' };
}

/** What a row-changing retry needs from the write: the object's planned refs and the lookup ids so far. */
interface RewriteContext {
  object: SeedObject;
  refs: SeedReference[];
  ids: ReadonlyMap<string, string[]>;
}

/** True when a failed row can be changed and resent: a picklist or duplicate rejection `options.regenerate` can fix, or a degradable one. */
const isRewriteRetry = (o: { result?: SaveResultLike }, options: WriteOptions, ctx: RewriteContext): boolean =>
  !!o.result &&
  ((!!options.regenerate && (isPicklistError(o.result) || duplicateFields(o.result, ctx.object).length > 0)) ||
    // A degradable error that names a field we know: a planned ref or one of the object's fields.
    degradeErrors(o.result).some(e =>
      e.fields?.some(n => ctx.refs.some(ref => ref.field === n) || ctx.object.fields.some(f => f.name === n))
    ));

/**
 * The row for an update by stored id: no `RecordTypeId`, user lookup or planned lookup, so an update never
 * rewrites the record's record type or relationships. The full row is kept for an insert (a stored id the
 * org no longer has is inserted instead).
 */
function forUpdate(row: SeedRecord, ctx: RewriteContext): SeedRecord {
  const skip = new Set(['RecordTypeId', ...(ctx.object.userReferences ?? []), ...ctx.refs.map(r => r.field)]);
  return Object.fromEntries(Object.entries(row).filter(([name]) => !skip.has(name)));
}

/** The changed row to resend for a rejected row, or undefined when nothing can change. */
function rewriteRow(
  row: SeedRecord,
  result: SaveResultLike,
  ctx: RewriteContext,
  options: WriteOptions
): SeedRecord | undefined {
  if (isPicklistError(result) || duplicateFields(result, ctx.object).length > 0) {
    const patch = options.regenerate?.(ctx.object, row, retryFields(result, ctx.object));
    return patch && changesRow(row, patch) ? { ...row, ...patch } : undefined;
  }
  return degrade(row, result, ctx.object, ctx.refs, ctx.ids, options);
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The outcome of one row in a save call. `text` is the log form ({@link errorText}). */
type RowOutcome =
  | { ok: true; id: string }
  | {
      ok: false;
      code?: string;
      message: string;
      text: string;
      result?: SaveResultLike;
      /** Org-wide limit the failure names (see {@link LIMIT_CODES}). */
      limit?: string;
      /** The org returned no result for this row. */
      noResult?: boolean;
      /** The insert call threw after it may have reached the org, so the rows may exist. Never resent. */
      unknown?: boolean;
    };

/**
 * One insert or update call with `allOrNone: false`, mapped to one outcome per sent
 * row. A thrown call fails every row with the thrown error (an insert that threw is
 * tagged `unknown`: the rows may exist in the org, unless it failed to connect); a row the org returned
 * no result for fails too (so leftover rows are never dropped silently). Never throws.
 */
async function save(
  connection: Connection,
  name: string,
  op: 'insert' | 'update',
  rows: SeedRecord[]
): Promise<RowOutcome[]> {
  try {
    const sobject = connection.sobject(name);
    const res = (await (op === 'insert'
      ? sobject.create(rows, { allOrNone: false })
      : sobject.update(rows as Array<SeedRecord & { Id: string }>, { allOrNone: false }))) as unknown;
    const saved = Array.isArray(res) ? (res as SaveResultLike[]) : [res as SaveResultLike];
    return rows.map((row, i): RowOutcome => {
      const r = saved[i];
      if (!r) return { ok: false, message: NO_RESULT, text: NO_RESULT, noResult: true };
      const id = r.id ?? (op === 'update' && typeof row.Id === 'string' ? row.Id : undefined);
      return r.success && id
        ? { ok: true, id }
        : { ok: false, ...errorOf(r), text: errorText(r), result: r, limit: limitCodeOf(r) };
    });
  } catch (error) {
    const message = messageOf(error);
    const limit = limitCodeOfThrown(error);
    const unknown = (op === 'insert' && !CONNECT_TIME_CODES.has(codeOf(error) ?? '')) || undefined;
    return rows.map(() => ({ ok: false, code: codeOf(error), message, text: message, limit, unknown }));
  }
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
 *   A row rejected as DUPLICATE_VALUE on known fields gets fresh values for just those fields.
 *   A row rejected as REQUIRED_FIELD_MISSING or FIELD_FILTER_VALIDATION_EXCEPTION
 *   on named fields is changed (see `degrade`) and resent. All of these share the
 *   same retry budget.
 * - A row the org rejected with a transient error ({@link isTransientError}), or an update call
 *   that threw one, is resent once ({@link WRITE_RETRIES}) after a short wait. An insert call
 *   that threw is never resent, because its rows may already exist. The one exception is a
 *   connect-time failure (ECONNREFUSED, ENOTFOUND, EAI_AGAIN): the call never reached the org.
 * - Rows with a stored id (`updateIds`) are updated by id; the rest are inserted.
 *   Nothing is ever deleted. `knownIds` (kept rows) stay available as lookup targets.
 * - Every row failure is recorded in `failures` with its error code and message;
 *   a write failure never throws.
 *
 * After the writes, the optional lookups the planner deferred are set by updating the written rows.
 *
 * Returns, per object, the written ids and the records with the values sent.
 * Logs one line per object, and its first error as text.
 *
 * An org-wide limit (storage or request limit) stops all remaining writes: the objects not yet
 * written come back with `skipped` set and their rows counted as failed. Retries stop too,
 * including the transient retry.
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
  const ids = new Map<string, string[]>([...(options.knownIds ?? [])].map(([name, known]) => [name, [...known]]));
  const results: SeedWriteResult[] = [];
  // Set when the org reports an org-wide limit: every remaining object is skipped.
  const limit: { hit?: string } = {};

  for (const name of plan.order) {
    if (options.signal?.aborted) break;
    const object = objects.get(name);
    if (options.skip?.has(name)) {
      logger.info(`Skipping ${name}: ${options.skip.get(name)}`);
      continue;
    }
    const generated = records.get(name) ?? [];
    if (!object || generated.length === 0) continue;

    const result: SeedWriteResult = {
      object: name,
      inserted: 0,
      updated: 0,
      failed: 0,
      ids: [],
      records: [],
      failures: []
    };
    const updateIds = options.updateIds?.get(name) ?? [];
    // Rows whose stored id is dead (see DEAD_ID_CODES), by row index: they are inserted instead of updated.
    const dead = new Map<number, string>();
    // Stored ids whose fresh insert went through: the plan drops these ids.
    const replaced: string[] = [];
    const fail = (index: number, failure: { code?: string; message: string }, text = failure.message): void => {
      const id = dead.has(index) ? undefined : updateIds[index];
      result.failed++;
      result.failures.push({
        index,
        op: id ? 'update' : 'insert',
        ...(id && { id }),
        ...(failure.code !== undefined && { code: failure.code }),
        message: failure.message
      });
      if (result.firstError === undefined) {
        result.firstError = text;
        if (failure.code !== undefined) result.firstErrorCode = failure.code;
      }
    };
    if (limit.hit) {
      for (let i = 0; i < generated.length; i++) fail(i, { message: `Skipped: ${limit.hit}` });
      result.skipped = `Skipped: ${limit.hit}`;
      results.push(result);
      logger.warn(`Seed ${name} skipped: ${limit.hit}`);
      continue;
    }
    const recordTypes = object.recordTypeIds ?? [];
    const rows: Array<{ index: number; values: SeedRecord }> = [];

    const refs = plan.insertReferences.get(name) ?? [];
    // Does not depend on the row: a required parent with no ids fails every row once.
    const missing = refs.find(ref => ref.required && (ids.get(ref.target) ?? []).length === 0);
    if (missing) {
      for (let i = 0; i < generated.length; i++)
        fail(i, { message: `No ${missing.target} record to link ${missing.field} to` });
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
        rows.push({ index: i, values: row });
      }
    }

    for (const op of ['update', 'insert'] as const) {
      const todo = rows.filter(r => (op === 'update') === (updateIds[r.index] !== undefined && !dead.has(r.index)));
      for (let start = 0; start < todo.length; start += CHUNK_SIZE) {
        if (options.signal?.aborted || limit.hit) break;
        await writeChunk(
          connection,
          { object, refs, ids },
          op,
          todo.slice(start, start + CHUNK_SIZE),
          updateIds,
          options,
          {
            accept: (id, values, index) => {
              if (op === 'insert') {
                result.inserted++;
                const gone = dead.get(index);
                if (gone) replaced.push(gone);
              } else result.updated++;
              result.ids.push(id);
              result.records.push({ id, values });
            },
            fail: (index, failure, text) => {
              const gone = updateIds[index];
              if (op === 'update' && gone && failure.code && DEAD_ID_CODES.has(failure.code)) dead.set(index, gone);
              else fail(index, failure, text);
            }
          },
          limit,
          logger
        );
      }
    }
    // Rows never sent because a limit or an abort stopped the loop count as failed, like a skipped object's rows.
    const unsent = rows.length - result.inserted - result.updated - result.failed;
    if (unsent > 0) {
      result.failed += unsent;
      result.firstError ??= limit.hit ? `Skipped: ${limit.hit}` : 'Stopped before the row was sent';
    }

    if (replaced.length > 0) {
      result.replacedIds = replaced;
      logger.info(`Seed ${name}: ${replaced.length} stored record(s) no longer exist in the org; inserted new ones`);
    }
    // Kept rows (not rewritten this run) stay available as lookup targets next to the written ones.
    // An id whose update failed for another reason is still a live record, so it stays; updated ids are
    // replaced (they are back in `result.ids`), and so are dead ids that a fresh insert replaced.
    ids.set(name, [
      ...(ids.get(name) ?? []).filter(id => !result.ids.includes(id) && !replaced.includes(id)),
      ...result.ids
    ]);
    results.push(result);
    if (result.inserted + result.updated > 0) {
      try {
        await options.onObjectWritten?.(result);
      } catch (error) {
        logger.warn(`Seed callback for ${name} failed: ${scrubSecrets(messageOf(error))}`);
      }
    }
    if (result.failed > 0) {
      try {
        options.onObjectFailed?.(result, plan.order.slice(plan.order.indexOf(name) + 1));
      } catch (error) {
        logger.warn(`Seed failure hook for ${name} failed: ${scrubSecrets(messageOf(error))}`);
      }
    }
    logger.info(
      `Seeded ${name}: ${result.inserted} inserted, ${result.updated > 0 ? `${result.updated} updated, ` : ''}${result.failed} failed`
    );
    if (result.firstError) logger.warn(`Seed ${name} first error: ${scrubSecrets(result.firstError)}`);
  }

  if (limit.hit) logger.warn(`Seeding stopped: ${limit.hit}`);
  else await linkDeferred(connection, plan, ids, results, options, logger);
  return results;
}

/**
 * Save one chunk of rows (insert, or update by stored id) and report each row once.
 * Only rows the org reported as not saved (or whose call never connected) are resent. That keeps
 * duplicates unlikely; it cannot rule them out (for example a response lost after the org committed):
 * - a rejected row that can be changed (restricted picklist, duplicate, or a degradable
 *   required-field or filter error) is resent up to {@link MAX_PICKLIST_RETRIES} times
 *   with the change applied (see {@link rewriteRow}); a row that cannot change is not resent;
 * - a transient failure ({@link isTransientError}) is retried up to {@link WRITE_RETRIES} time
 *   after `baseDelayMs`, except for an insert call that threw after it may have reached the org
 *   (unknown outcome, never resent; a connect-time failure is resent).
 * An org-wide limit (`limit.hit`) or an abort stops retrying; rows still pending then fail
 * with their last error. Never throws.
 */
async function writeChunk(
  connection: Connection,
  ctx: RewriteContext,
  op: 'insert' | 'update',
  chunk: ReadonlyArray<{ index: number; values: SeedRecord }>,
  updateIds: readonly string[],
  options: WriteOptions,
  report: {
    accept: (id: string, values: SeedRecord, index: number) => void;
    fail: (index: number, failure: { code?: string; message: string }, text?: string) => void;
  },
  limit: { hit?: string },
  logger: ILogger
): Promise<void> {
  const { object } = ctx;
  const sleep = options.sleep ?? defaultSleep;
  type Pending = {
    index: number;
    values: SeedRecord;
    rewriteTries: number;
    transientTries: number;
    last?: Extract<RowOutcome, { ok: false }>;
  };
  // Settled rows, reported in row order at the end so ids stay in row order after retries.
  const done: Array<{ index: number; report: () => void }> = [];
  const failWith = (index: number, last: Extract<RowOutcome, { ok: false }>): void =>
    void done.push({ index, report: () => report.fail(index, last, last.text) });
  let pending: Pending[] = chunk.map(r => ({ ...r, rewriteTries: 0, transientTries: 0 }));
  for (let first = true; pending.length > 0; first = false) {
    if (!first) {
      if (pending.some(r => r.last && !isRewriteRetry(r.last, options, ctx)) && !options.signal?.aborted && !limit.hit)
        await sleep(options.baseDelayMs ?? BASE_DELAY_MS);
      if (options.signal?.aborted || limit.hit) {
        // Rows that would have been retried fail with their last error.
        for (const { index, last } of pending) if (last) failWith(index, last);
        break;
      }
      // The changed rows are built only now, after the abort check (as before a resend).
      const resend: Pending[] = [];
      for (const r of pending) {
        if (!r.last?.result || !isRewriteRetry(r.last, options, ctx)) resend.push(r);
        else {
          const values = rewriteRow(r.values, r.last.result, ctx, options);
          if (values) resend.push({ ...r, values });
          else failWith(r.index, r.last);
        }
      }
      pending = resend;
      if (pending.length === 0) break;
    }
    const sent = pending.map(r =>
      op === 'update' ? { Id: updateIds[r.index], ...forUpdate(r.values, ctx) } : r.values
    );
    const outcomes = await save(connection, object.name, op, sent);
    const missing = outcomes.filter(o => !o.ok && o.noResult).length;
    if (missing > 0) logger.warn(`Seed ${object.name}: ${missing} ${first ? '' : 'retried '}row(s) got no result`);
    const unknown = outcomes.filter(o => !o.ok && o.unknown).length;
    if (unknown > 0)
      logger.warn(
        `Seed ${object.name}: insert call threw, ${unknown} ${first ? '' : 'retried '}row(s) may exist in the org and are not resent`
      );
    const next: Pending[] = [];
    outcomes.forEach((o, i) => {
      const row = pending[i];
      if (o.ok) {
        done.push({
          index: row.index,
          report: () => report.accept(o.id, op === 'update' ? forUpdate(row.values, ctx) : row.values, row.index)
        });
        return;
      }
      if (o.limit) limit.hit ??= o.limit;
      if (!o.limit && isRewriteRetry(o, options, ctx) && row.rewriteTries < MAX_PICKLIST_RETRIES) {
        next.push({ ...row, rewriteTries: row.rewriteTries + 1, last: o });
      } else if (!o.limit && !o.unknown && row.transientTries < WRITE_RETRIES && isTransientError(o.code, o.message)) {
        next.push({ ...row, transientTries: row.transientTries + 1, last: o });
      } else {
        failWith(row.index, o);
      }
    });
    pending = next;
  }
  done.sort((x, y) => x.index - y.index).forEach(d => d.report());
}

/**
 * Second pass: set the optional lookups the planner deferred (they closed a cycle). Runs after all
 * inserts, for each object written this run and each object in `options.relink`. Every row of the object
 * is updated, kept rows (`knownIds`, earlier runs) as well as the ones written now, so a resume or a retry
 * leaves no row unlinked; setting the same value again is harmless. Each row gets a target id picked from
 * `ids` by name, rotating over the target's ids; a self lookup chains row i to row i+1 and leaves the last
 * row unset (no wrap-around, so no row points at itself and the chain has no cycle). Writes only: no
 * records are read. Best-effort: update failures are logged and counted in `linkFailed` (never in
 * `failed`), and nothing throws. Lookups that did not fully link are listed in `pendingLinks` so the
 * caller can keep them for the next run. Updates go in chunks of {@link CHUNK_SIZE}; the run stops on abort.
 */
async function linkDeferred(
  connection: Connection,
  plan: SeedPlan,
  ids: ReadonlyMap<string, string[]>,
  results: SeedWriteResult[],
  options: WriteOptions,
  logger: ILogger
): Promise<void> {
  for (const name of options.relink ?? []) {
    if (!results.some(r => r.object === name) && plan.deferred.some(d => d.object === name))
      results.push({ object: name, inserted: 0, updated: 0, failed: 0, ids: [], records: [], failures: [] });
  }
  for (const result of [...results]) {
    const all = ids.get(result.object) ?? [];
    const refs = plan.deferred.filter(d => d.object === result.object);
    if (all.length === 0 || refs.length === 0) continue;
    const pending: Array<{ field: string; target: string }> = [];
    for (const ref of refs) {
      if (options.signal?.aborted) return;
      const self = ref.target === ref.object;
      const targets = self ? all : (ids.get(ref.target) ?? []);
      // One row cannot point at another row of its own.
      if (self && all.length < 2) continue;
      if (targets.length === 0) {
        pending.push({ field: ref.field, target: ref.target });
        continue;
      }
      // Self lookup: a chain i -> i+1; the last row has nothing to point at and is not updated.
      const rows = (self ? all.slice(0, -1) : all).map((id, i) => ({
        Id: id,
        [ref.field]: self ? targets[i + 1] : targets[i % targets.length]
      }));
      let firstError: string | undefined;
      let linkedHere = 0;
      let refFailed = false;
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
              refFailed = true;
              firstError ??= errorText(r);
            }
          }
        } catch (error) {
          result.linkFailed = (result.linkFailed ?? 0) + chunk.length;
          refFailed = true;
          firstError ??= messageOf(error);
        }
      }
      if (refFailed) pending.push({ field: ref.field, target: ref.target });
      if (linkedHere > 0) logger.info(`Linked ${linkedHere} ${ref.object}.${ref.field} row(s) to ${ref.target}`);
      if (firstError) logger.warn(`Seed link ${ref.object}.${ref.field} first error: ${scrubSecrets(firstError)}`);
    }
    result.pendingLinks = pending;
  }
}
