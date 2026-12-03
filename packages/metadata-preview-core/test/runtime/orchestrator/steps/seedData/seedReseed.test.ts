import {
  buildWriteInputs,
  decideReseed,
  finalPlanRecords,
  isFullySeeded
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedReseed';
import type { StoredSeedPlan } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanWriter';
import { SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import type { SeedWriteResult } from '../../../../../src/runtime/orchestrator/steps/seedData/seedWriter';

const obj = (name: string): SeedObject => ({
  name,
  label: name,
  fields: [],
  references: [{ field: 'Parent__c', target: 'P', required: false }],
  userReferences: ['Boss__c']
});
const recs = (n: number, prefix = 'id') =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    values: { Name: `n${i}`, Parent__c: 'OLD', Boss__c: 'OLDU', RecordTypeId: 'OLDRT' }
  }));
const plan = (extra: Partial<StoredSeedPlan> = {}): StoredSeedPlan => ({
  object: 'A__c',
  orgId: 'ORG1',
  fingerprint: 'fp',
  records: recs(6),
  ...extra
});
const decide = (p: StoredSeedPlan | undefined, fp = 'fp', orgId = 'ORG1') =>
  decideReseed({
    objects: [obj('A__c')],
    plans: new Map([['A__c', p]]),
    fingerprints: new Map([['A__c', fp]]),
    orgId
  })[0];

describe('decideReseed', () => {
  it('case 1: same org and fingerprint skips when full', () => {
    expect(decide(plan())).toMatchObject({ case: '1', generateCount: 0 });
  });
  it('case 1 never tops up: a completed plan with fewer than 6 rows is trusted as it is', () => {
    expect(decide(plan({ records: recs(2) }))).toMatchObject({ case: '1', generateCount: 0 });
    expect(decide(plan({ records: recs(2) })).resume).toBeUndefined();
  });
  it('a completed plan without records is no usable plan (case 3), not a case 1 that seeds nothing', () => {
    expect(decide(plan({ records: [] }))).toMatchObject({ case: '3', generateCount: 6 });
  });
  it('case 2: other org, same fingerprint reuses saved values', () => {
    expect(decide(plan(), 'fp', 'ORG2')).toMatchObject({ case: '2', generateCount: 0 });
  });
  it('case 3: no plan, or no fingerprint', () => {
    expect(decide(undefined)).toMatchObject({ case: '3', generateCount: 6 });
    expect(decide(plan({ fingerprint: undefined }))).toMatchObject({ case: '3', generateCount: 6 });
  });
  it('case 4: same org, other fingerprint regenerates', () => {
    expect(decide(plan(), 'new')).toMatchObject({ case: '4', generateCount: 6 });
  });
  it('case 4b: other org and other fingerprint', () => {
    expect(decide(plan(), 'new', 'ORG2')).toMatchObject({ case: '4b', generateCount: 6 });
  });
  it('inProgress, same org, same fingerprint: resumes as a top-up of the missing rows', () => {
    const base = { inProgress: true, records: recs(4) };
    expect(decide(plan(base))).toMatchObject({ case: '1', generateCount: 2, resume: true });
    expect(decide(plan({ ...base, records: [] }))).toMatchObject({ case: '1', generateCount: 6, resume: true });
  });
  it('inProgress, same org, other or no fingerprint: the rows are of an older schema, so case 4 (update stored ids)', () => {
    const base = { inProgress: true, records: recs(4) };
    expect(decide(plan({ ...base, fingerprint: 'old' }), 'new')).toMatchObject({ case: '4', generateCount: 6 });
    expect(decide(plan({ ...base, fingerprint: undefined }))).toMatchObject({ case: '4', generateCount: 6 });
    expect(decide(plan({ ...base, fingerprint: 'old' }), 'new').resume).toBeUndefined();
    expect(decide(plan({ ...base, records: recs(9), fingerprint: 'old' }), 'new')).toMatchObject({
      case: '4',
      generateCount: 9
    });
  });
  it('inProgress, other org or no org: ignored, handled as case 3, never as case 2', () => {
    const base = { inProgress: true, records: recs(6) };
    expect(decide(plan(base), 'fp', 'ORG2')).toMatchObject({ case: '3', generateCount: 6 });
    expect(decide(plan({ ...base, orgId: undefined }))).toMatchObject({ case: '3', generateCount: 6 });
    expect(decide(plan(base), 'fp', 'ORG2').resume).toBeUndefined();
  });
  it('a plan without the flag decides as before', () => {
    expect(decide(plan()).resume).toBeUndefined();
    expect(decide(plan({ inProgress: false }))).toMatchObject({ case: '1', generateCount: 0 });
  });
  it('case 5: a plan without orgId counts as a different org', () => {
    expect(decide(plan({ orgId: undefined }))).toMatchObject({ case: '2' });
    expect(decide(plan({ orgId: undefined }), 'new')).toMatchObject({ case: '4b' });
  });
  it('treats each object on its own, with no cascade', () => {
    const d = decideReseed({
      objects: [obj('P__c'), obj('A__c')],
      plans: new Map([
        ['P__c', plan({ object: 'P__c' })],
        ['A__c', plan()]
      ]),
      fingerprints: new Map([
        ['P__c', 'changed'],
        ['A__c', 'fp']
      ]),
      orgId: 'ORG1'
    });
    expect(d.map(x => x.case)).toEqual(['4', '1']);
  });
  it('decides the org question per object on a mixed set', () => {
    const d = decideReseed({
      objects: [obj('A__c'), obj('B__c'), obj('C__c'), obj('D__c')],
      plans: new Map([
        ['A__c', plan({ object: 'A__c' })],
        ['B__c', plan({ object: 'B__c', orgId: 'OLD', fingerprint: 'stale' })],
        ['C__c', plan({ object: 'C__c', orgId: undefined })],
        ['D__c', undefined]
      ]),
      fingerprints: new Map(['A__c', 'B__c', 'C__c', 'D__c'].map(n => [n, 'fp'])),
      orgId: 'ORG1'
    });
    expect(d.map(x => x.case)).toEqual(['1', '4b', '2', '3']);
    expect(isFullySeeded(d)).toBe(false);
    expect(isFullySeeded([d[0]])).toBe(true);
  });
  it('an object absent from the plan seeds in full', () => {
    const d = decideReseed({ objects: [obj('A__c')], plans: new Map(), fingerprints: new Map(), orgId: 'O' });
    expect(d[0]).toMatchObject({ case: '3', generateCount: 6 });
  });
});

describe('isFullySeeded', () => {
  it('only when every object is a case 1 that is not a resume', () => {
    expect(isFullySeeded([decide(plan())])).toBe(true);
    expect(isFullySeeded([decide(plan({ records: recs(5) }))])).toBe(true);
    expect(isFullySeeded([decide(plan({ inProgress: true, records: recs(5) }))])).toBe(false);
    expect(isFullySeeded([decide(plan(), 'new')])).toBe(false);
    expect(isFullySeeded([])).toBe(false);
  });
});

describe('buildWriteInputs', () => {
  const objects = new Map([['A__c', obj('A__c')]]);
  const gen = (n: number) => new Map([['A__c', Array.from({ length: n }, (_, i) => ({ Name: `g${i}` }))]]);

  it('case 1 full: no rows, ids kept as lookup targets', () => {
    const w = buildWriteInputs([decide(plan())], objects, gen(0));
    expect(w.rows.size).toBe(0);
    expect(w.knownIds.get('A__c')).toHaveLength(6);
  });
  it('case 1: no rows, the stored ids stay as lookup targets', () => {
    const w = buildWriteInputs([decide(plan({ records: recs(4) }))], objects, gen(2));
    expect(w.rows.get('A__c')).toBeUndefined();
    expect(w.knownIds.get('A__c')).toEqual(['id0', 'id1', 'id2', 'id3']);
    expect(w.updateIds.size).toBe(0);
  });
  it('a resume: only the new rows up to 6 in total, nothing updated', () => {
    const w = buildWriteInputs([decide(plan({ inProgress: true, records: recs(4) }))], objects, gen(2));
    expect(w.rows.get('A__c')).toEqual([{ Name: 'g0' }, { Name: 'g1' }]);
    expect(w.updateIds.size).toBe(0);
  });
  it('case 2: saved values without old-org lookups, plus a top-up', () => {
    const w = buildWriteInputs([decide(plan({ records: recs(5) }), 'fp', 'ORG2')], objects, gen(1));
    const rows = w.rows.get('A__c')!;
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ Name: 'n0' });
    expect(rows[5]).toEqual({ Name: 'g0' });
    expect(w.updateIds.size).toBe(0);
  });
  it('case 2: every saved value is kept unchanged except lookup, user lookup and RecordTypeId', () => {
    const saved = plan({
      records: [
        {
          id: 'x',
          values: { Name: 'n', Amount__c: 5, Flag__c: true, Parent__c: 'P', Boss__c: 'U', RecordTypeId: 'RT' }
        }
      ]
    });
    const w = buildWriteInputs([decide(saved, 'fp', 'ORG2')], objects, gen(0));
    expect(w.rows.get('A__c')).toEqual([{ Name: 'n', Amount__c: 5, Flag__c: true }]);
  });
  it('case 4: regenerated rows with the stored ids to update', () => {
    const w = buildWriteInputs([decide(plan({ records: recs(4) }), 'new')], objects, gen(6));
    expect(w.rows.get('A__c')).toHaveLength(6);
    expect(w.updateIds.get('A__c')).toEqual(['id0', 'id1', 'id2', 'id3']);
  });
  it('case 4: more than 6 stored rows are all regenerated and all updated by id', () => {
    const d = decide(plan({ records: recs(9) }), 'new');
    expect(d).toMatchObject({ case: '4', generateCount: 9 });
    const w = buildWriteInputs([d], objects, gen(9));
    expect(w.rows.get('A__c')).toHaveLength(9);
    expect(w.updateIds.get('A__c')).toEqual(Array.from({ length: 9 }, (_, i) => `id${i}`));
  });
  it('case 4b: more than 6 stored rows still insert only a standard set', () => {
    expect(decide(plan({ records: recs(9) }), 'new', 'ORG2')).toMatchObject({ case: '4b', generateCount: 6 });
  });
  it('case 4b and 3: all rows inserted, nothing updated', () => {
    for (const d of [decide(plan(), 'new', 'ORG2'), decide(undefined)]) {
      const w = buildWriteInputs([d], objects, gen(6));
      expect(w.rows.get('A__c')).toHaveLength(6);
      expect(w.updateIds.size).toBe(0);
    }
  });
});

describe('isFullySeeded with a resumed plan', () => {
  it('is false while an inProgress plan still has to be finished, even with all rows', () => {
    const d = decide(plan({ inProgress: true }));
    expect(d).toMatchObject({ case: '1', generateCount: 0, resume: true });
    expect(isFullySeeded([d])).toBe(false);
    expect(isFullySeeded([decide(plan())])).toBe(true);
  });
});

describe('finalPlanRecords', () => {
  const result = (ids: string[]): SeedWriteResult => ({
    object: 'A__c',
    inserted: ids.length,
    updated: 0,
    failed: 0,
    ids,
    records: ids.map(id => ({ id, values: { Name: id } })),
    failures: []
  });
  it('returns undefined when nothing was written', () => {
    expect(finalPlanRecords(decide(plan()), undefined)).toBeUndefined();
    expect(finalPlanRecords(decide(plan(), 'new'), result([]))).toBeUndefined();
  });
  it('case 4 keeps stored records that were not rewritten', () => {
    const out = finalPlanRecords(decide(plan({ records: recs(3) }), 'new'), result(['id0', 'id1', 'n1']))!;
    expect(out.map(r => r.id)).toEqual(['id0', 'id1', 'n1', 'id2']);
  });
  it('case 4 drops a stored id that was replaced because its record is gone', () => {
    const r = { ...result(['id0', 'id1', 'fresh']), replacedIds: ['id2'] };
    const out = finalPlanRecords(decide(plan({ records: recs(4) }), 'new'), r)!;
    expect(out.map(x => x.id)).toEqual(['id0', 'id1', 'fresh', 'id3']);
  });
  it('a resumed plan appends to the kept records like a top-up', () => {
    const out = finalPlanRecords(decide(plan({ inProgress: true, records: recs(4) })), result(['x', 'y']))!;
    expect(out.map(r => r.id)).toEqual(['id0', 'id1', 'id2', 'id3', 'x', 'y']);
  });
  it('case 2, 3 and 4b use only the written records', () => {
    for (const d of [decide(plan(), 'fp', 'ORG2'), decide(undefined), decide(plan(), 'new', 'ORG2')]) {
      expect(finalPlanRecords(d, result(['a']))!.map(r => r.id)).toEqual(['a']);
    }
  });
});
