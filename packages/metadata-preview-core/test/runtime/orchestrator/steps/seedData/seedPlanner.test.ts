import { planSeedOrder } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanner';
import { SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';

const obj = (name: string, refs: SeedObject['references'] = []): SeedObject => ({
  name,
  label: name,
  fields: [],
  references: refs
});

describe('planSeedOrder', () => {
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

  it('drops an object whose required lookup closes a cycle and keeps unrelated ones', () => {
    const plan = planSeedOrder([
      obj('A', [{ field: 'B__c', target: 'B', required: true }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C')
    ]);
    expect(plan.dropped).toEqual(['B']);
    expect(plan.order).not.toContain('B');
    expect([...plan.order].sort()).toEqual(['A', 'C']);
  });

  it('ignores lookups to objects that are not being seeded', () => {
    const plan = planSeedOrder([obj('A', [{ field: 'Ghost__c', target: 'Ghost', required: true }])]);
    expect(plan.order).toEqual(['A']);
    expect(plan.insertReferences.get('A')).toEqual([]);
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

  it('walks a shared ancestor only once when checking an optional edge', () => {
    const plan = planSeedOrder([
      obj('E', [{ field: 'D__c', target: 'D', required: false }]),
      obj('D', [
        { field: 'B__c', target: 'B', required: true },
        { field: 'C__c', target: 'C', required: true }
      ]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }]),
      obj('C', [{ field: 'A__c', target: 'A', required: true }]),
      obj('A')
    ]);
    expect(plan.order).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});
