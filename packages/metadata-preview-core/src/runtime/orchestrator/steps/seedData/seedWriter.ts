import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { SeedPlan } from './seedPlanner';
import { SeedObject, SeedRecord } from './seedTypes';

/** sObject Collections ceiling per call. */
const CHUNK_SIZE = 200;

type SaveResultLike = { success: boolean; id?: string; errors?: Array<{ message?: string } | string> };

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
}

export interface WriteOptions {
  /** Preview user; every User lookup points at it. */
  userId?: string;
  /** Share of records that get an optional lookup set, 0..1. Default {@link OPTIONAL_LOOKUP_FILL_RATIO}. */
  optionalLookupFillRatio?: number;
  /** Called right after each object's inserts finish (only when at least one row went in). */
  onObjectWritten?: (result: SeedWriteResult) => void | Promise<void>;
  /** Checked before each object and each chunk; on abort the writer stops and returns the partial results. */
  signal?: AbortSignal;
  /** Injectable for tests. */
  random?: () => number;
}

function errorText(result: SaveResultLike): string {
  const first = result.errors?.[0];
  if (!first) return 'unknown error';
  return typeof first === 'string' ? first : (first.message ?? 'unknown error');
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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
 *
 * Returns, per object, the inserted ids and the records with the values sent.
 * Logs one line per object, and its first error as text.
 *
 * `options.signal` stops the run between objects and chunks; the partial
 * results so far are returned (an in-flight insert call is not interrupted).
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
    const recordTypes = object.recordTypeIds ?? [];
    const rows: SeedRecord[] = [];

    for (const [i, values] of generated.entries()) {
      const row: SeedRecord = { ...values };
      for (const field of object.userReferences ?? []) if (options.userId) row[field] = options.userId;
      if (recordTypes.length > 0) row.RecordTypeId = recordTypes[i % recordTypes.length];
      const missing = (plan.insertReferences.get(name) ?? []).find(ref => {
        const parents = ids.get(ref.target) ?? [];
        if (parents.length > 0) {
          if (ref.required) row[ref.field] = parents[i % parents.length];
          else if (random() < fillRatio) {
            row[ref.field] = parents[Math.floor(random() * parents.length)];
          }
        }
        return ref.required && parents.length === 0;
      });
      if (missing) fail(`No ${missing.target} record to link ${missing.field} to`);
      else rows.push(row);
    }

    for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
      if (options.signal?.aborted) break;
      const chunk = rows.slice(start, start + CHUNK_SIZE);
      try {
        const res = (await connection.sobject(name).create(chunk, { allOrNone: false })) as unknown;
        const saved = Array.isArray(res) ? (res as SaveResultLike[]) : [res as SaveResultLike];
        saved.forEach((r, i) => {
          if (r.success && r.id) {
            result.inserted++;
            result.ids.push(r.id);
            result.records.push({ id: r.id, values: chunk[i] });
          } else fail(errorText(r));
        });
      } catch (error) {
        for (let i = 0; i < chunk.length; i++) fail(messageOf(error));
      }
    }

    ids.set(name, result.ids);
    results.push(result);
    if (result.inserted > 0) {
      try {
        await options.onObjectWritten?.(result);
      } catch (error) {
        logger.warn(`Seed callback for ${name} failed: ${messageOf(error)}`);
      }
    }
    logger.info(`Seeded ${name}: ${result.inserted} inserted, ${result.failed} failed`);
    if (result.firstError) logger.warn(`Seed ${name} first error: ${result.firstError}`);
  }

  return results;
}
