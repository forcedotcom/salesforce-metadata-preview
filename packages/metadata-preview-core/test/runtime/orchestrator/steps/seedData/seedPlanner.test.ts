import { planSeedOrder } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanner';
import { SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';

const obj = (name: string, refs: SeedObject['references'] = []): SeedObject => ({
  name,
  label: name,
  fields: [],
  references: refs
});

describe('planSeedOrder', () => {
  it('breaks an optional cycle by code-unit name order, not the host locale', () => {
    // Code-unit order puts 'a1' before 'a_b' ('1' < '_'), and 'B' before 'a' (upper before lower).
    const digit = planSeedOrder([
      obj('a_b', [{ field: 'X__c', target: 'a1', required: false }]),
      obj('a1', [{ field: 'Y__c', target: 'a_b', required: false }])
    ]);
    expect(digit.deferred).toEqual([{ object: 'a_b', field: 'X__c', target: 'a1' }]);
    const mixed = planSeedOrder([
      obj('a', [{ field: 'X__c', target: 'B', required: false }]),
      obj('B', [{ field: 'Y__c', target: 'a', required: false }])
    ]);
    expect(mixed.deferred).toEqual([{ object: 'a', field: 'X__c', target: 'B' }]);
  });

  it('orders parents before children', () => {
    const plan = planSeedOrder([
      obj('C', [{ field: 'B__c', target: 'B', required: true }]),
      obj('B', [{ field: 'A__c', target: 'A', required: false }]),
      obj('A')
    ]);
    expect(plan.order).toEqual(['A', 'B', 'C']);
  });

  it('drops the optional edge of a cycle, never the required one', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'B__c', target: 'B', required: false }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }])
    ]);
    expect(plan.order).toEqual(['A', 'B']);
    expect(plan.insertReferences.get('A')).toEqual([]);
    expect(plan.insertReferences.get('B')).toEqual([{ field: 'A__c', target: 'A', required: true }]);
  });

  it('always drops self-lookups', () => {
    const plan = planSeedOrder([obj('A', [{ field: 'Parent__c', target: 'A', required: false }])]);
    expect(plan.order).toEqual(['A']);
    expect(plan.insertReferences.get('A')).toEqual([]);
  });

  it('drops both members of a required 2-cycle and keeps unrelated ones', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'B__c', target: 'B', required: true }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C')
    ]);
    expect(plan.dropped).toEqual(['A', 'B']);
    expect(plan.order).toEqual(['C']);
  });

  it('drops every member of a required 3-cycle', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'B__c', target: 'B', required: true }]),
      obj('B', [{ field: 'C__c', target: 'C', required: true }]),
      obj('C', [{ field: 'A__c', target: 'A', required: true }])
    ]);
    expect(plan.dropped).toEqual(['A', 'B', 'C']);
    expect(plan.order).toEqual([]);
  });

  it('drops dependents of a dropped object transitively, but not optional dependents', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'B__c', target: 'B', required: true }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('D', [{ field: 'A__c', target: 'A', required: true }]),
      obj('E', [{ field: 'D__c', target: 'D', required: true }]),
      obj('F', [{ field: 'A__c', target: 'A', required: false }])
    ]);
    expect(plan.dropped).toEqual(['A', 'B', 'D', 'E']);
    expect(plan.order).toEqual(['F']);
    expect(plan.insertReferences.get('F')).toEqual([]);
  });

  it('gives the same plan for any input order', () => {
    const objs = [
      obj('A', [
        { field: 'B__c', target: 'B', required: true },
        { field: 'C__c', target: 'C', required: false }
      ]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C', [{ field: 'D__c', target: 'D', required: false }]),
      obj('D', [{ field: 'C__c', target: 'C', required: false }]),
      obj('E', [{ field: 'A__c', target: 'A', required: true }])
    ];
    const plans = [objs, [...objs].reverse(), [objs[2], objs[4], objs[0], objs[3], objs[1]]].map(planSeedOrder);
    for (const p of plans.slice(1)) {
      expect(p.order).toEqual(plans[0].order);
      expect(p.dropped).toEqual(plans[0].dropped);
      expect(p.deferred).toEqual(plans[0].deferred);
    }
    expect(plans[0].dropped).toEqual(['A', 'B', 'E']);
  });

  it('records optional edges skipped for a cycle as deferred', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'B__c', target: 'B', required: false }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }])
    ]);
    expect(plan.deferred).toEqual([{ object: 'A', field: 'B__c', target: 'B' }]);
  });

  it('records self-references as deferred', () => {
    const plan = planSeedOrder([obj('A', [{ field: 'Parent__c', target: 'A', required: false }])]);
    expect(plan.deferred).toEqual([{ object: 'A', field: 'Parent__c', target: 'A' }]);
  });

  it('defers nothing when no edge closes a cycle', () => {
    const plan = planSeedOrder([obj('A', [{ field: 'B__c', target: 'B', required: false }]), obj('B')]);
    expect(plan.deferred).toEqual([]);
  });

  it('ignores optional lookups to objects that are not being seeded', () => {
    const plan = planSeedOrder([obj('A', [{ field: 'Ghost__c', target: 'Ghost', required: false }])]);
    expect(plan.order).toEqual(['A']);
    expect(plan.insertReferences.get('A')).toEqual([]);
  });

  it('drops an object with a required lookup to an absent target, and its dependents', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'Ghost__c', target: 'Ghost', required: true }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C')
    ]);
    expect(plan.dropped).toEqual(['A', 'B']);
    expect(plan.order).toEqual(['C']);
  });

  it('finds a cycle through a chain and a diamond, dropping only the optional edge', () => {
    // D -> B -> A and D -> C -> A (diamond), then A optionally -> D closes a cycle.
    const plan = planSeedOrder([
      obj('A', [{ field: 'D__c', target: 'D', required: false }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C', [{ field: 'A__c', target: 'A', required: true }]),
      obj('D', [
        { field: 'B__c', target: 'B', required: true },
        { field: 'C__c', target: 'C', required: true }
      ])
    ]);
    expect(plan.order).toEqual(['A', 'B', 'C', 'D']);
    expect(plan.insertReferences.get('A')).toEqual([]);
  });

  it('keeps an optional lookup that does not close a cycle', () => {
    const plan = planSeedOrder([obj('A', [{ field: 'B__c', target: 'B', required: false }]), obj('B')]);
    expect(plan.order).toEqual(['B', 'A']);
    expect(plan.insertReferences.get('A')).toEqual([{ field: 'B__c', target: 'B', required: false }]);
  });

  it('walks a shared ancestor only once per reachability check', () => {
    // Layered diamond: 2^14 paths to the bottom, but only 28 distinct nodes.
    const layers = 14;
    const objs: SeedObject[] = [];
    for (let i = 0; i < layers; i++) {
      const refs =
        i === layers - 1 ? [] : ['A', 'B'].map(s => ({ field: `f${s}__c`, target: `${s}${i + 1}`, required: true }));
      objs.push(obj(`A${i}`, refs), obj(`B${i}`, refs));
    }
    objs.push(obj('X', [{ field: 'T__c', target: 'A0', required: false }]));
    // Each node must be expanded once per walk. Without the seen-set the walk visits 2^14 paths per
    // check and the run does not finish; the result below is only reachable with the seen-set.
    const plan = planSeedOrder(objs);
    expect(plan.order[0]).toBe('A13');
    expect(plan.order.at(-1)).toBe('X');
    expect(plan.order).toHaveLength(objs.length);
  });

  it('keeps the shared-ancestor edge and defers nothing when no cycle closes', () => {
    const plan = planSeedOrder([
      obj('A1'),
      obj('B1', [{ field: 'A__c', target: 'A1', required: true }]),
      obj('C1', [{ field: 'A__c', target: 'A1', required: true }]),
      obj('X', [
        { field: 'B__c', target: 'B1', required: false },
        { field: 'C__c', target: 'C1', required: false }
      ])
    ]);
    expect(plan.deferred).toEqual([]);
    expect(plan.dropped).toEqual([]);
    expect(plan.order).toEqual(['A1', 'B1', 'C1', 'X']);
    expect(plan.insertReferences.get('X')).toEqual([
      { field: 'B__c', target: 'B1', required: false },
      { field: 'C__c', target: 'C1', required: false }
    ]);
  });

  it('defers the optional edge that closes a cycle through a shared ancestor, with exact refs', () => {
    const plan = planSeedOrder([
      obj('A1', [{ field: 'X__c', target: 'X', required: false }]),
      obj('B1', [{ field: 'A__c', target: 'A1', required: true }]),
      obj('C1', [{ field: 'A__c', target: 'A1', required: true }]),
      obj('X', [
        { field: 'B__c', target: 'B1', required: true },
        { field: 'C__c', target: 'C1', required: true }
      ])
    ]);
    expect(plan.deferred).toEqual([{ object: 'A1', field: 'X__c', target: 'X' }]);
    expect(plan.order).toEqual(['A1', 'B1', 'C1', 'X']);
    expect(plan.insertReferences.get('A1')).toEqual([]);
  });

  it('returns an empty plan for no objects', () => {
    const plan = planSeedOrder([]);
    expect(plan.order).toEqual([]);
    expect(plan.dropped).toEqual([]);
    expect(plan.deferred).toEqual([]);
    expect(plan.insertReferences.size).toBe(0);
  });

  it('reports deferred optional edges by name, not required or kept ones', () => {
    const plan = planSeedOrder([
      obj('A', [
        { field: 'B__c', target: 'B', required: false },
        { field: 'Self__c', target: 'A', required: false }
      ]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C', [{ field: 'A__c', target: 'A', required: false }])
    ]);
    // Edges are processed in sorted (object, target, field) order.
    expect(plan.deferred).toEqual([
      { object: 'A', field: 'Self__c', target: 'A' },
      { object: 'A', field: 'B__c', target: 'B' }
    ]);
    expect(planSeedOrder([obj('A'), obj('B', [{ field: 'A__c', target: 'A', required: false }])]).deferred).toEqual([]);
  });

  it('does not defer edges of an object dropped for a required cycle', () => {
    const plan = planSeedOrder([
      obj('A', [
        { field: 'B__c', target: 'B', required: true },
        { field: 'S__c', target: 'A', required: false }
      ]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }])
    ]);
    expect(plan.dropped.length).toBeGreaterThan(0);
    expect(plan.deferred.every(d => !plan.dropped.includes(d.object))).toBe(true);
  });
});
