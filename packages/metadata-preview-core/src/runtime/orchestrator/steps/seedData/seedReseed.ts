import type { SeedPlanRecord, StoredSeedPlan } from './seedPlanWriter';
import { RECORDS_PER_OBJECT, SeedObject, SeedRecord } from './seedTypes';
import type { SeedWriteResult } from './seedWriter';

/**
 * Per-object re-seed cases (live org = the current preview org id; a plan with no
 * orgId counts as a different org):
 *  1   same org, same fingerprint,       skip, keep ids. NEVER tops up: a completed plan is trusted as it is,
 *      plan not inProgress               so a row that failed for another reason is not retried on every preview
 *  2   other org, same fingerprint       insert the saved values (no regeneration)
 *      same org, plan left inProgress    RESUME (shown as case 1 with `resume`), ONLY when the plan's fingerprint
 *      and the same fingerprint          equals the current one: the stored rows are already in the org and match
 *                                        the schema, so generate only enough to reach RECORDS_PER_OBJECT in total
 *                                        (none when they are all there; the plan is just finished). An
 *                                        inProgress plan with another (or no) fingerprint holds rows of an older
 *                                        schema: it takes the case 4 path below
 *  3   no plan, no fingerprint, a plan   generate and insert (an inProgress plan from another org is ignored)
 *      without records, or an inProgress
 *      plan of another org
 *  4   same org, other fingerprint       regenerate; update every stored id (more than RECORDS_PER_OBJECT
 *                                        too, so no old row keeps stale values), insert the rest
 *  4b  other org, other fingerprint      regenerate and insert all
 * Nothing is ever deleted from the org.
 */
export type ReseedCase = '1' | '2' | '3' | '4' | '4b';

export interface ReseedDecision {
  object: string;
  case: ReseedCase;
  /** Rows to generate for this object (0 when nothing new is needed). */
  generateCount: number;
  /** The stored plan records (empty when there is no plan). */
  stored: SeedPlanRecord[];
  /** True for a same-org plan left inProgress: tops up to RECORDS_PER_OBJECT and still has to finish the plan. */
  resume?: boolean;
}

export interface ReseedInput {
  objects: readonly SeedObject[];
  /** Stored plan per object; missing key = no plan. */
  plans: ReadonlyMap<string, StoredSeedPlan | undefined>;
  /** Fingerprint per object, computed from the current schema. */
  fingerprints: ReadonlyMap<string, string>;
  /** Id of the current preview org. */
  orgId: string;
}

/** Decide the case for every object. One object's plan never affects another's decision. */
export function decideReseed(input: ReseedInput): ReseedDecision[] {
  return input.objects.map(object => {
    const plan = input.plans.get(object.name);
    const stored = plan?.records ?? [];
    const missing = Math.max(0, RECORDS_PER_OBJECT - stored.length);
    const sameOrg = !!plan?.orgId && plan.orgId === input.orgId;
    const sameFingerprint = !!plan?.fingerprint && plan.fingerprint === input.fingerprints.get(object.name);
    // Resume (only here, never in case 1): a run that did not finish this object left its rows in the org, so
    // generate just enough to reach RECORDS_PER_OBJECT in total, never a full new set. Only when the rows were
    // made under the current schema; otherwise the plan is treated like a completed one with another
    // fingerprint (case 4: regenerate, update the stored ids, insert the rest).
    if (plan?.inProgress && sameOrg && sameFingerprint)
      return { object: object.name, case: '1', generateCount: missing, stored, resume: true };
    // No usable plan: none, no records (a case 1 on it would seed nothing, run after run), an inProgress plan of
    // another org (ignored), or a completed plan with no fingerprint. A same-org inProgress plan with rows of
    // another schema goes on to case 4, even without a fingerprint.
    const ignored = !plan || stored.length === 0 || (plan.inProgress ? !sameOrg : !plan.fingerprint);
    if (ignored) return { object: object.name, case: '3', generateCount: RECORDS_PER_OBJECT, stored };
    // Case 1 never tops up, even when fewer than RECORDS_PER_OBJECT rows are stored.
    if (sameOrg && sameFingerprint) return { object: object.name, case: '1', generateCount: 0, stored };
    if (sameFingerprint) return { object: object.name, case: '2', generateCount: missing, stored };
    // Case 4 rewrites every stored row, so it generates one row per stored id when there are more than the usual set.
    const generateCount = sameOrg ? Math.max(RECORDS_PER_OBJECT, stored.length) : RECORDS_PER_OBJECT;
    return { object: object.name, case: sameOrg ? '4' : '4b', generateCount, stored };
  });
}

/** True when every object is case 1 (a completed plan, nothing to insert) and none is a resume: nothing to do. */
export const isFullySeeded = (decisions: readonly ReseedDecision[]): boolean =>
  decisions.length > 0 && decisions.every(d => d.case === '1' && !d.resume);

/** Fields the writer sets itself (lookups, user lookups, record type); saved values must not carry old-org ids. */
const writerOwnedFields = (object: SeedObject): Set<string> =>
  new Set([...object.references.map(r => r.field), ...(object.userReferences ?? []), 'RecordTypeId']);

export interface WriteInputs {
  /** Rows to send per object (saved values first for case 2, then generated rows). */
  rows: Map<string, SeedRecord[]>;
  /** Stored ids to update by id (case 4). */
  updateIds: Map<string, string[]>;
  /** Ids already in the org that stay as lookup targets (case 1 and a resume). */
  knownIds: Map<string, string[]>;
}

/** Turn decisions plus freshly generated rows into what the writer needs. */
export function buildWriteInputs(
  decisions: readonly ReseedDecision[],
  objects: ReadonlyMap<string, SeedObject>,
  generated: ReadonlyMap<string, SeedRecord[]>
): WriteInputs {
  const out: WriteInputs = { rows: new Map(), updateIds: new Map(), knownIds: new Map() };
  for (const d of decisions) {
    const fresh = (generated.get(d.object) ?? []).slice(0, d.generateCount);
    if (d.case === '1') {
      // Trusted as is: the ids are never checked against the org (no record reads). Records deleted
      // since the plan was written stay in the list and give bad lookups; they are not re-created.
      // Case 1 has nothing to insert; only a resume has rows here (the top-up to RECORDS_PER_OBJECT).
      out.knownIds.set(
        d.object,
        d.stored.map(r => r.id)
      );
      if (fresh.length > 0) out.rows.set(d.object, fresh);
    } else if (d.case === '2') {
      // Saved values are the ones the plan reader kept: it already dropped keys that are not fields of the object.
      const owned = writerOwnedFields(objects.get(d.object)!);
      const saved = d.stored.map(r => Object.fromEntries(Object.entries(r.values).filter(([k]) => !owned.has(k))));
      out.rows.set(d.object, [...saved, ...fresh]);
    } else {
      out.rows.set(d.object, fresh);
      if (d.case === '4') {
        out.updateIds.set(
          d.object,
          d.stored.map(r => r.id)
        );
      }
    }
  }
  return out;
}

/**
 * The records to put in the object's plan file after the write, or undefined when
 * the file must stay as it is (nothing new was written).
 *  - a resume (the only case 1 decision that inserts): the kept records plus the new ones;
 *  - case 4: the written records plus stored ones that were not rewritten (still in the org), minus the
 *    stored ids that were replaced because their record is gone;
 *  - other cases: the written records (new org ids).
 */
export function finalPlanRecords(
  decision: ReseedDecision,
  result: SeedWriteResult | undefined
): SeedPlanRecord[] | undefined {
  const written = result?.records ?? [];
  if (written.length === 0) return undefined;
  if (decision.case === '1') return [...decision.stored, ...written];
  if (decision.case === '4') {
    const ids = new Set(written.map(r => r.id));
    // A stored id whose record is gone was replaced by a fresh insert (already in `written`): it leaves the plan.
    const gone = new Set(result?.replacedIds ?? []);
    return [...written, ...decision.stored.filter(r => !ids.has(r.id) && !gone.has(r.id))];
  }
  return written;
}
