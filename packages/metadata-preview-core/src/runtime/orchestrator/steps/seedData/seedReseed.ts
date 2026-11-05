import type { SeedPlanRecord, StoredSeedPlan } from './seedPlanWriter';
import { RECORDS_PER_OBJECT, SeedObject, SeedRecord } from './seedTypes';
import type { SeedWriteResult } from './seedWriter';

/**
 * Per-object re-seed cases (live org = the current preview org id; a plan with no
 * orgId counts as a different org):
 *  1   same org, same fingerprint        skip, keep ids; top up to RECORDS_PER_OBJECT
 *  2   other org, same fingerprint       insert the saved values (no regeneration)
 *  3   no plan, or no fingerprint        generate and insert
 *  4   same org, other fingerprint       regenerate; update stored ids, insert the rest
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
    if (!plan || !plan.fingerprint)
      return { object: object.name, case: '3', generateCount: RECORDS_PER_OBJECT, stored };
    const sameOrg = !!plan.orgId && plan.orgId === input.orgId;
    const sameFingerprint = plan.fingerprint === input.fingerprints.get(object.name);
    if (sameOrg && sameFingerprint) return { object: object.name, case: '1', generateCount: missing, stored };
    if (sameFingerprint) return { object: object.name, case: '2', generateCount: missing, stored };
    return { object: object.name, case: sameOrg ? '4' : '4b', generateCount: RECORDS_PER_OBJECT, stored };
  });
}

/** True when every object is case 1 with a full set of rows: nothing to do. */
export const isFullySeeded = (decisions: readonly ReseedDecision[]): boolean =>
  decisions.length > 0 && decisions.every(d => d.case === '1' && d.generateCount === 0);

/** Fields the writer sets itself (lookups, user lookups, record type); saved values must not carry old-org ids. */
const writerOwnedFields = (object: SeedObject): Set<string> =>
  new Set([...object.references.map(r => r.field), ...(object.userReferences ?? []), 'RecordTypeId']);

export interface WriteInputs {
  /** Rows to send per object (saved values first for case 2, then generated rows). */
  rows: Map<string, SeedRecord[]>;
  /** Stored ids to update by id (case 4). */
  updateIds: Map<string, string[]>;
  /** Ids already in the org that stay as lookup targets (case 1). */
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
      out.knownIds.set(
        d.object,
        d.stored.map(r => r.id)
      );
      if (fresh.length > 0) out.rows.set(d.object, fresh);
    } else if (d.case === '2') {
      const owned = writerOwnedFields(objects.get(d.object)!);
      const saved = d.stored.map(r => Object.fromEntries(Object.entries(r.values).filter(([k]) => !owned.has(k))));
      out.rows.set(d.object, [...saved, ...fresh]);
    } else {
      out.rows.set(d.object, fresh);
      if (d.case === '4') {
        out.updateIds.set(
          d.object,
          d.stored.slice(0, RECORDS_PER_OBJECT).map(r => r.id)
        );
      }
    }
  }
  return out;
}

/**
 * The records to put in the object's plan file after the write, or undefined when
 * the file must stay as it is (nothing new was written).
 *  - case 1 top-up: the kept records plus the new ones;
 *  - case 4: the written records plus stored ones that were not rewritten (still in the org);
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
    return [...written, ...decision.stored.filter(r => !ids.has(r.id))];
  }
  return written;
}
