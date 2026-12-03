import { Connection } from '@salesforce/core';
import {
  DescribeSObjectLike,
  DESCRIBE_BUDGET_FACTOR,
  DESCRIBE_RETRY_DELAY_MS,
  MAX_PULLED,
  buildSeedObjects,
  lookupTarget,
  toSeedObject
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedSchema';
import { DEFAULT_MAX_OBJECTS } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import { planSeedOrder } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanner';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

describe('toSeedObject', () => {
  const describe_: DescribeSObjectLike = {
    name: 'Child__c',
    label: 'Child',
    createable: true,
    fields: [
      { name: 'Id', label: 'Id', type: 'id', createable: false, nillable: false, defaultedOnCreate: true },
      {
        name: 'Name',
        label: 'Name',
        type: 'string',
        createable: true,
        nillable: false,
        defaultedOnCreate: false,
        length: 80
      },
      {
        name: 'OwnerId',
        label: 'Owner',
        type: 'reference',
        createable: true,
        nillable: false,
        defaultedOnCreate: true,
        referenceTo: ['User']
      },
      {
        name: 'Parent__c',
        label: 'Parent',
        type: 'reference',
        createable: true,
        nillable: false,
        defaultedOnCreate: false,
        referenceTo: ['Parent__c']
      },
      {
        name: 'Other__c',
        label: 'Other',
        type: 'reference',
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
        referenceTo: ['NotSeeded__c']
      },
      {
        name: 'Total__c',
        label: 'Total',
        type: 'currency',
        createable: false,
        nillable: true,
        defaultedOnCreate: false,
        calculated: true
      },
      {
        name: 'Stage__c',
        label: 'Stage',
        type: 'picklist',
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
        picklistValues: [
          { value: 'Open', active: true },
          { value: 'Old', active: false }
        ]
      },
      {
        name: 'Active__c',
        label: 'Active',
        type: 'boolean',
        createable: true,
        nillable: false,
        defaultedOnCreate: true
      }
    ]
  };

  it('keeps settable fields, drops system/calculated, and keeps only in-set references', () => {
    const o = toSeedObject(describe_, new Set(['child__c', 'parent__c']));
    expect(o.fields.map(f => f.name)).toEqual(['Name', 'Stage__c', 'Active__c']);
    expect(o.fields[0]).toMatchObject({ required: true, length: 80 });
    expect(o.fields[1].picklistValues).toEqual(['Open']);
    expect(o.fields[2].required).toBe(false); // defaulted on create
    expect(o.references).toEqual([{ field: 'Parent__c', target: 'parent__c', required: true }]);
  });
  it('with fieldsInUse, keeps only used, required, and identity fields', () => {
    const o = toSeedObject(describe_, new Set(['child__c', 'parent__c']), new Set(['active__c']));
    expect(o.fields.map(f => f.name)).toEqual(['Name', 'Active__c']);
    expect(o.references.map(r => r.field)).toEqual(['Parent__c']); // required, so kept
  });
});

describe('buildSeedObjects', () => {
  const ref = (name: string, target: string, required = false) => ({
    name,
    label: name,
    type: 'reference',
    createable: true,
    nillable: !required,
    defaultedOnCreate: false,
    referenceTo: [target]
  });
  const text = (name: string) => ({
    name,
    label: name,
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false
  });
  const describes: Record<string, DescribeSObjectLike> = {
    Car__c: {
      name: 'Car__c',
      label: 'Car',
      createable: true,
      fields: [
        text('Name'),
        text('Notes__c'),
        ref('Buyer__c', 'Contact'),
        ref('Rep__c', 'User'),
        ref('Lot__c', 'Lot__c', true)
      ]
    },
    Deal__c: {
      name: 'Deal__c',
      label: 'Deal',
      createable: true,
      fields: [text('Name'), ref('Account__c', 'Account', true)]
    },
    Account: {
      name: 'Account',
      label: 'Account',
      createable: true,
      fields: [{ ...text('Name'), nillable: false }, text('Fax')]
    },
    Lot__c: { name: 'Lot__c', label: 'Lot', createable: true, fields: [text('Name')] },
    Flags__c: { name: 'Flags__c', label: 'Flags', createable: true, customSetting: true, fields: [text('Name')] },
    Gated__c: {
      name: 'Gated__c',
      label: 'Gated',
      createable: true,
      fields: [text('Name'), ref('Flags__c', 'Flags__c', true)]
    },
    Contact: {
      name: 'Contact',
      label: 'Contact',
      createable: true,
      fields: [{ ...text('LastName'), nillable: false }, text('Email'), text('Fax'), text('Title')]
    }
  };

  const lookup = (name: string): DescribeSObjectLike | undefined =>
    describes[Object.keys(describes).find(k => k.toLowerCase() === name.toLowerCase()) ?? ''];

  const usage = (
    customObjects: string[],
    standardObjects: string[] = [],
    definedObjects: string[] = [],
    fields: Record<string, string[]> = {}
  ) => ({
    customObjects,
    standardObjects,
    definedObjects,
    fieldsInUse: new Map(Object.entries(fields).map(([k, v]) => [k, new Set(v)]))
  });

  it('stops before the first wave when already aborted, and between waves', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `o${i}__c`);
    const ac = new AbortController();
    const describe = jest.fn(async (name: string) => {
      ac.abort();
      return { name, label: name, createable: true, fields: [] };
    });
    const out = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(names),
      200,
      createStubLogger(),
      ac.signal
    );
    expect(describe).toHaveBeenCalledTimes(5); // one wave, then stop
    expect(out).toHaveLength(5);

    const pre = new AbortController();
    pre.abort();
    const none = jest.fn();
    await buildSeedObjects(
      { describe: none } as unknown as Connection,
      usage(names),
      200,
      createStubLogger(),
      pre.signal
    );
    expect(none).not.toHaveBeenCalled();
  });

  it('re-tries other polymorphic candidates when the chosen required target was never described', async () => {
    const child = {
      name: 'Child__c',
      label: 'Child',
      createable: true,
      fields: [text('Name'), { ...ref('Poly__c', 'Blocked__c', true), referenceTo: ['Blocked__c', 'Real__c'] }]
    };
    const describe = jest.fn(async (name: string) => {
      if (name === 'child__c') return child;
      if (name === 'blocked__c') return { name: 'Blocked__c', label: 'B', createable: false, fields: [] };
      if (name === 'real__c') return { name: 'Real__c', label: 'R', createable: true, fields: [text('Name')] };
      throw new Error('NOT_FOUND');
    });
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['child__c']),
      200,
      createStubLogger()
    );
    expect(objects.map(o => o.name).sort()).toEqual(['child__c', 'real__c']);
    expect(objects.find(o => o.name === 'child__c')!.references).toEqual([
      { field: 'Poly__c', target: 'real__c', required: true }
    ]);
  });

  it('counts alternate polymorphic targets toward MAX_PULLED', async () => {
    // MAX_PULLED - 1 required parents plus Blocked__c fill the limit; the alternate Real__c must not be pulled.
    const parents = Array.from({ length: MAX_PULLED - 1 }, (_, i) => `P${i}__c`);
    const child = {
      name: 'Child__c',
      label: 'Child',
      createable: true,
      fields: [
        text('Name'),
        ...parents.map(p => ref(`${p}Ref`, p, true)),
        { ...ref('Poly__c', 'Blocked__c', true), referenceTo: ['Blocked__c', 'Real__c'] }
      ]
    };
    const describe = jest.fn(async (name: string) => {
      if (name === 'child__c') return child;
      if (name === 'blocked__c') return { name: 'Blocked__c', label: 'B', createable: false, fields: [] };
      return { name, label: name, createable: true, fields: [text('Name')] };
    });
    const log = createStubLogger();
    const objects = await buildSeedObjects({ describe } as unknown as Connection, usage(['child__c']), 200, log);
    expect(describe).not.toHaveBeenCalledWith('real__c');
    expect(objects.map(o => o.name)).not.toContain('real__c');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('not pulling real__c'));
  });

  it('describes referenced objects and required parents, skips setup objects, trims objects the project does not define', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['car__c'], ['contact'], ['car__c'], { contact: ['email'] }),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['car__c', 'contact', 'lot__c']);
    const byName = new Map(objects.map(o => [o.name, o]));
    // Defined in the project: all fields. Lookup to Contact is seeded because Contact is referenced.
    expect(byName.get('car__c')!.fields.map(f => f.name)).toEqual(['Name', 'Notes__c']);
    expect(byName.get('car__c')!.references.map(r => r.target)).toEqual(['contact', 'lot__c']);
    // Not defined in the project: only used + required + identity fields.
    expect(byName.get('contact')!.fields.map(f => f.name)).toEqual(['LastName', 'Email', 'Title']);
    // Lot__c is a required parent, not defined in the project: identity field Name only.
    expect(byName.get('lot__c')!.fields.map(f => f.name)).toEqual(['Name']);
  });

  it('skips a custom setting referenced by Apex and logs it', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    const logger = createStubLogger();
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['flags__c', 'lot__c'], [], ['lot__c']),
      200,
      logger
    );
    expect(objects.map(o => o.name)).toEqual(['lot__c']);
    expect(logger.info).toHaveBeenCalledWith('Skipping flags__c: custom setting');
  });

  it('treats a required parent that is a custom setting as absent so the planner drops dependents', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['gated__c'], [], ['gated__c']),
      200,
      createStubLogger()
    );
    expect(objects.map(o => o.name)).toEqual(['gated__c']);
    const plan = planSeedOrder(objects);
    expect(plan.dropped).toEqual(['gated__c']);
    expect(plan.order).toHaveLength(0);
  });

  it('does not describe an optional standard lookup target the project never references', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['car__c'], [], ['car__c']),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['car__c', 'lot__c']);
  });

  it('resolves a code-only lowercase name against referenceTo and seeds the object once', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['deal__c'], ['account'], [], { account: ['fax'] }),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['account', 'deal__c']);
    expect(objects.filter(o => o.name === 'account')).toHaveLength(1);
    expect(objects.find(o => o.name === 'deal__c')!.references).toEqual([
      { field: 'Account__c', target: 'account', required: true }
    ]);
    expect(objects.find(o => o.name === 'account')!.fields.map(f => f.name)).toEqual(['Name', 'Fax']);
  });

  it('collapses mixed-case duplicates into one describe', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['Car__c', 'car__c'], ['Contact', 'contact']),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['car__c', 'contact', 'lot__c']);
  });

  it('never enumerates org objects', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    const describeGlobal = jest.fn();
    await buildSeedObjects(
      { describe, describeGlobal } as unknown as Connection,
      usage(['car__c']),
      200,
      createStubLogger()
    );
    expect(describeGlobal).not.toHaveBeenCalled();
  });

  it('honors the object cap', async () => {
    const logger = createStubLogger();
    const capped = await buildSeedObjects(
      { describe: jest.fn(async (name: string) => lookup(name)) } as unknown as Connection,
      usage(['car__c'], ['contact']),
      1,
      logger
    );
    // Contact is trimmed; Car__c's required parent Lot__c is pulled in beyond the cap.
    expect(capped.map(o => o.name).sort()).toEqual(['car__c', 'lot__c']);
    expect(logger.warn).toHaveBeenCalledWith('Seed object cap (1) reached; not seeding: contact');
  });

  it('keeps the more-used object under the cap over an alphabetically earlier one', async () => {
    const describe = jest.fn(async (name: string) => lookup(name));
    const out = await buildSeedObjects(
      { describe } as unknown as Connection,
      { ...usage(['car__c'], ['contact']), objectUseCounts: new Map([['Contact', 5]]) },
      1,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0])).toContain('contact');
    expect(out.map(o => o.name)).toEqual(['contact']);
  });

  it('exempts a required parent the project already queued from the cap', async () => {
    const out = await buildSeedObjects(
      { describe: jest.fn(async (name: string) => lookup(name)) } as unknown as Connection,
      // Cap 1: Car__c is first by name; Lot__c is queued behind it but required by Car__c.
      usage(['car__c', 'lot__c']),
      1,
      createStubLogger()
    );
    expect(out.map(o => o.name).sort()).toEqual(['car__c', 'lot__c']);
  });

  it('fills a required polymorphic lookup that includes User with the user, and pulls no other target', async () => {
    const d: Record<string, DescribeSObjectLike> = {
      w__c: {
        name: 'W__c',
        label: 'W',
        createable: true,
        fields: [text('Name'), { ...ref('Who__c', 'x', true), referenceTo: ['Account', 'User'] }]
      },
      account: describes.Account
    };
    const describe = jest.fn(async (n: string) => d[n]);
    const out = await buildSeedObjects({ describe } as unknown as Connection, usage(['w__c']), 200, createStubLogger());
    expect(describe.mock.calls.map(c => c[0])).toEqual(['w__c']);
    expect(out[0].references).toEqual([]);
    expect(out[0].userReferences).toEqual(['Who__c']);
  });

  it('pulls required parents transitively, beyond the cap', async () => {
    const chain: Record<string, DescribeSObjectLike> = {
      a__c: { name: 'A__c', label: 'A', createable: true, fields: [text('Name'), ref('B__c', 'B__c', true)] },
      b__c: { name: 'B__c', label: 'B', createable: true, fields: [text('Name'), ref('C__c', 'C__c', true)] },
      c__c: { name: 'C__c', label: 'C', createable: true, fields: [text('Name')] }
    };
    const objects = await buildSeedObjects(
      { describe: jest.fn(async (n: string) => chain[n]) } as unknown as Connection,
      usage(['a__c']),
      1,
      createStubLogger()
    );
    expect(objects.map(o => o.name).sort()).toEqual(['a__c', 'b__c', 'c__c']);
  });

  it('handles a cycle of required parents without hanging', async () => {
    const cyc: Record<string, DescribeSObjectLike> = {
      a__c: { name: 'A__c', label: 'A', createable: true, fields: [text('Name'), ref('B__c', 'B__c', true)] },
      b__c: { name: 'B__c', label: 'B', createable: true, fields: [text('Name'), ref('A__c', 'A__c', true)] }
    };
    const describe = jest.fn(async (n: string) => cyc[n]);
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['a__c']),
      200,
      createStubLogger()
    );
    expect(describe).toHaveBeenCalledTimes(2);
    expect(objects).toHaveLength(2);
    expect(planSeedOrder(objects).dropped).toEqual(['a__c', 'b__c']);
  });

  it('drops a child whose required parent is not createable, with its dependents, in plan.dropped', async () => {
    const d: Record<string, DescribeSObjectLike> = {
      kid__c: { name: 'Kid__c', label: 'K', createable: true, fields: [text('Name'), ref('P__c', 'Par__c', true)] },
      gk__c: { name: 'Gk__c', label: 'G', createable: true, fields: [text('Name'), ref('K__c', 'Kid__c', true)] },
      par__c: { name: 'Par__c', label: 'P', createable: false, fields: [text('Name')] }
    };
    const objects = await buildSeedObjects(
      { describe: jest.fn(async (n: string) => d[n]) } as unknown as Connection,
      usage(['kid__c', 'gk__c']),
      200,
      createStubLogger()
    );
    const plan = planSeedOrder(objects);
    expect(plan.dropped).toEqual(['gk__c', 'kid__c']);
    expect(plan.order).toEqual([]);
  });

  it('does not pull an excluded required target (user) and drops the child', async () => {
    const d: Record<string, DescribeSObjectLike> = {
      x__c: { name: 'X__c', label: 'X', createable: true, fields: [text('Name'), ref('U__c', 'Group', true)] }
    };
    const describe = jest.fn(async (n: string) => d[n]);
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['x__c']),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0])).toEqual(['x__c']);
    expect(planSeedOrder(objects).dropped).toEqual(['x__c']);
  });

  it('uses one polymorphic rule in toSeedObject and requiredParents', async () => {
    const poly = (referenceTo: string[]) => ({ ...ref('W__c', 'x', true), referenceTo });
    const d: Record<string, DescribeSObjectLike> = {
      w__c: {
        name: 'W__c',
        label: 'W',
        createable: true,
        fields: [text('Name'), poly(['Group', 'Lot__c', 'Account'])]
      },
      lot__c: describes.Lot__c
    };
    const describe = jest.fn(async (n: string) => d[n]);
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['w__c']),
      200,
      createStubLogger()
    );
    // Group is excluded, so the first seedable target (Lot__c) is pulled and wired.
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['lot__c', 'w__c']);
    expect(objects.find(o => o.name === 'w__c')!.references).toEqual([
      { field: 'W__c', target: 'lot__c', required: true }
    ]);
    expect(lookupTarget(['Group', 'Lot__c', 'Account'], new Set())).toBe('lot__c');
    expect(lookupTarget(['Lot__c', 'Account'], new Set(['account']))).toBe('account');
    expect(lookupTarget(['Group'], new Set())).toBe('group');
  });

  describe('describe budget', () => {
    const failing = (names: string[]) =>
      jest.fn(async (n: string) => {
        if (names.includes(n)) throw new Error('boom');
        return { name: n, label: n, createable: false, fields: [] } as DescribeSObjectLike;
      });
    const many = Array.from({ length: 12 }, (_, i) => `o${String(i).padStart(2, '0')}__c`);

    it('stops describing at 3 x maxObjects and warns once; failed and non-createable count', async () => {
      const logger = createStubLogger();
      const describe = failing([]);
      await buildSeedObjects({ describe } as unknown as Connection, usage(many), 2, logger);
      expect(DESCRIBE_BUDGET_FACTOR).toBe(3);
      expect(describe).toHaveBeenCalledTimes(6);
      const budgetWarns = (logger.warn as jest.Mock).mock.calls.filter(c => String(c[0]).includes('describe budget'));
      expect(budgetWarns).toHaveLength(1);
      expect(budgetWarns[0][0]).toContain('6');
    });

    it('logs no cap or budget warning after abort', async () => {
      const logger = createStubLogger();
      const ac = new AbortController();
      const describe = jest.fn(async (name: string) => {
        ac.abort();
        return { name, label: name, createable: true, fields: [] } as DescribeSObjectLike;
      });
      await buildSeedObjects({ describe } as unknown as Connection, usage(many), 2, logger, ac.signal);
      const warns = (logger.warn as jest.Mock).mock.calls.map(c => String(c[0]));
      expect(warns.filter(w => w.includes('cap') || w.includes('budget'))).toHaveLength(0);
    });

    it('does not change behavior below the budget', async () => {
      const logger = createStubLogger();
      const describe = jest.fn(async (n: string) => lookup(n));
      await buildSeedObjects({ describe } as unknown as Connection, usage(['car__c']), 200, logger);
      expect((logger.warn as jest.Mock).mock.calls.filter(c => String(c[0]).includes('budget'))).toHaveLength(0);
    });
  });

  it('skips objects whose describe fails, with no local fallback schema', async () => {
    const logger = createStubLogger();
    const describe = jest.fn(async (name: string) => {
      if (name === 'ghost__c' || name === 'contact') throw new Error('NOT_FOUND');
      return lookup(name);
    });
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['ghost__c', 'car__c'], ['contact'], ['ghost__c']),
      200,
      logger,
      undefined,
      undefined,
      { sleep }
    );
    expect(objects.map(o => o.name)).not.toContain('ghost__c');
    expect(logger.warn).toHaveBeenCalledWith('Skipping ghost__c: describe failed: NOT_FOUND');
    expect(logger.warn).toHaveBeenCalledWith('Skipping contact: describe failed: NOT_FOUND');
  });

  it('does not log the cap warning after an abort', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `o${i}__c`);
    const ac = new AbortController();
    const logger = createStubLogger();
    const describe = jest.fn(async (name: string) => {
      ac.abort();
      return { name, label: name, createable: true, fields: [] };
    });
    await buildSeedObjects({ describe } as unknown as Connection, usage(names), 5, logger, ac.signal);
    const warns = (logger.warn as jest.Mock).mock.calls.map(c => String(c[0]));
    expect(warns.some(w => w.includes('Seed object cap'))).toBe(false);
  });

  it('returns nothing without describing or warning when maxObjects is 0', async () => {
    const logger = createStubLogger();
    const describe = jest.fn();
    const out = await buildSeedObjects({ describe } as unknown as Connection, usage(['car__c']), 0, logger);
    expect(out).toEqual([]);
    expect(describe).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  describe('maxObjects validation', () => {
    const names = Array.from({ length: 205 }, (_, i) => `o${String(i).padStart(3, '0')}__c`);
    const seeded = async (maxObjects: number): Promise<number> => {
      const describe = jest.fn(async (name: string) => ({ name, label: name, createable: true, fields: [] }));
      const out = await buildSeedObjects(
        { describe } as unknown as Connection,
        usage(names),
        maxObjects,
        createStubLogger()
      );
      return out.length;
    };

    it.each([NaN, 2.5, Infinity, -Infinity, undefined as unknown as number])(
      'uses the default cap for %p (not a whole number)',
      async value => {
        expect(await seeded(value)).toBe(DEFAULT_MAX_OBJECTS);
      }
    );

    it.each([0, -1])('seeds nothing for %p', async value => {
      expect(await seeded(value)).toBe(0);
    });

    it('caps at a whole number', async () => {
      expect(await seeded(3)).toBe(3);
    });
  });

  it('logs a failed standard describe as text, not an error object', async () => {
    const logger = createStubLogger();
    const describe = jest.fn(async () => {
      throw new Error('no access');
    });
    await buildSeedObjects(
      { describe } as unknown as Connection,
      usage([], ['contact']),
      200,
      logger,
      undefined,
      undefined,
      {
        sleep
      }
    );
    expect(logger.warn).toHaveBeenCalledWith('Skipping contact: describe failed: no access');
  });
});

const sleep = jest.fn(async (_ms: number, _signal?: AbortSignal): Promise<void> => undefined);

describe('buildSeedObjects describe retry', () => {
  const conn = (fn: (name: string, n: number) => unknown) => {
    const counts: Record<string, number> = {};
    const describe = jest.fn(async (name: string) => {
      counts[name] = (counts[name] ?? 0) + 1;
      const out = fn(name, counts[name]);
      if (out instanceof Error) throw out;
      return out;
    });
    return { connection: { describe } as unknown as Connection, describe };
  };
  const ok = (name: string) => ({ name, label: name, createable: true, fields: [] });
  const use = (names: string[]) => ({
    customObjects: names,
    standardObjects: [],
    definedObjects: names,
    fieldsInUse: new Map<string, Set<string>>()
  });
  const err = (message: string, errorCode?: string) => Object.assign(new Error(message), { errorCode });
  const transient = () => err('socket hang up', 'ECONNRESET');
  const build = (
    connection: Connection,
    names: string[],
    unavailable: Array<[string, string | undefined]> = [],
    extra: Partial<Parameters<typeof buildSeedObjects>[6]> = {},
    signal?: AbortSignal
  ) =>
    buildSeedObjects(connection, use(names), 200, createStubLogger(), signal, undefined, {
      sleep,
      retryDelayMs: 7,
      onDescribeUnavailable: (n, why) => unavailable.push([n, why]),
      ...extra
    });
  beforeEach(() => sleep.mockClear());

  it('retries a transient failure once after a wait and keeps the object when the retry works', async () => {
    const { connection, describe } = conn((name, n) => (n === 1 ? transient() : ok(name)));
    const out = await build(connection, ['a__c']);
    expect(describe).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(7, undefined);
    expect(out.map(o => o.name)).toEqual(['a__c']);
  });

  it('waits once per wave, not once per object', async () => {
    const { connection } = conn((name, n) => (n === 1 ? transient() : ok(name)));
    await build(connection, ['a__c', 'b__c', 'c__c']);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('retries only once, then skips the object and reports it with the error', async () => {
    const { connection, describe } = conn(name => (name === 'b__c' ? ok(name) : transient()));
    const unavailable: Array<[string, string | undefined]> = [];
    const out = await build(connection, ['a__c', 'b__c'], unavailable);
    expect(describe.mock.calls.filter(c => c[0] === 'a__c')).toHaveLength(2);
    expect(out.map(o => o.name)).toEqual(['b__c']);
    expect(unavailable).toEqual([['a__c', 'socket hang up']]);
  });

  it.each([
    ['not found', () => err('The requested resource does not exist', 'NOT_FOUND')],
    ['invalid type', () => err("sObject type 'x__c' is not supported.", 'INVALID_TYPE')]
  ])('does not retry a %s error: skips and reports it at once', async (_label, makeError) => {
    const { connection, describe } = conn(name => (name === 'b__c' ? ok(name) : makeError()));
    const unavailable: Array<[string, string | undefined]> = [];
    const out = await build(connection, ['a__c', 'b__c'], unavailable);
    expect(describe.mock.calls.filter(c => c[0] === 'a__c')).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(out.map(o => o.name)).toEqual(['b__c']);
    expect(unavailable[0][0]).toBe('a__c');
    expect(unavailable[0][1]).toEqual(expect.any(String));
  });

  it('breaker: when a whole wave fails twice, later waves are not described and are reported', async () => {
    const names = Array.from({ length: 8 }, (_, i) => `o${i}__c`);
    const { connection, describe } = conn(() => transient());
    const unavailable: Array<[string, string | undefined]> = [];
    const out = await build(connection, names, unavailable);
    expect(out).toEqual([]);
    // First wave of 5, twice. The other 3 are never described.
    expect(describe).toHaveBeenCalledTimes(10);
    expect(unavailable.map(([n]) => n).sort()).toEqual([...names].sort());
    const never = unavailable.filter(([n]) => !describe.mock.calls.some(c => c[0] === n));
    expect(never).toHaveLength(3);
    expect(never[0][1]).toContain('failed twice');
  });

  it('breaker: a session error stops describing at once, with no retry', async () => {
    const names = Array.from({ length: 8 }, (_, i) => `o${i}__c`);
    const { connection, describe } = conn(() => err('Session expired or invalid', 'INVALID_SESSION_ID'));
    const unavailable: Array<[string, string | undefined]> = [];
    await build(connection, names, unavailable);
    expect(describe).toHaveBeenCalledTimes(5);
    expect(sleep).not.toHaveBeenCalled();
    expect(unavailable).toHaveLength(8);
    expect(unavailable.at(-1)?.[1]).toContain('session error');
  });

  it('does not trip the breaker when only some of a wave failed twice', async () => {
    const names = Array.from({ length: 7 }, (_, i) => `o${i}__c`);
    const { connection } = conn(name => (name === 'o0__c' ? transient() : ok(name)));
    const unavailable: Array<[string, string | undefined]> = [];
    const out = await build(connection, names, unavailable);
    expect(out).toHaveLength(6);
    expect(unavailable.map(([n]) => n)).toEqual(['o0__c']);
  });

  it('an abort during the wait ends it at once: no retry, no further waves', async () => {
    const ctrl = new AbortController();
    const { connection, describe } = conn(() => {
      setTimeout(() => ctrl.abort(), 10);
      return transient();
    });
    const started = Date.now();
    // Real sleep (default 5 s): the signal must wake it.
    await buildSeedObjects(connection, use(['a__c', 'b__c']), 200, createStubLogger(), ctrl.signal);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(describe).toHaveBeenCalledTimes(2);
  });

  it('waits DESCRIBE_RETRY_DELAY_MS (5 s) by default', async () => {
    expect(DESCRIBE_RETRY_DELAY_MS).toBe(5000);
    const { connection } = conn((name, n) => (n === 1 ? transient() : ok(name)));
    await buildSeedObjects(connection, use(['a__c']), 200, createStubLogger(), undefined, undefined, { sleep });
    expect(sleep).toHaveBeenCalledWith(5000, undefined);
  });
});

describe('toSeedObject special references', () => {
  it('keeps User lookups (not OwnerId) and assignable record types apart from seeded references', () => {
    const ref = (name: string, referenceTo: string[]) => ({
      name,
      label: name,
      type: 'reference',
      createable: true,
      nillable: true,
      defaultedOnCreate: false,
      referenceTo
    });
    const o = toSeedObject(
      {
        name: 'Car__c',
        label: 'Car',
        createable: true,
        fields: [ref('OwnerId', ['Group', 'User']), ref('Manager__c', ['User'])],
        recordTypeInfos: [
          { recordTypeId: '012MASTER', available: true, master: true },
          { recordTypeId: '012A', available: true, master: false, developerName: 'Basic' },
          { recordTypeId: '012HIDDEN', available: false, master: false, developerName: 'Hidden' }
        ]
      },
      new Set(['Car__c'])
    );
    expect(o.references).toEqual([]);
    expect(o.userReferences).toEqual(['Manager__c']);
    expect(o.recordTypeIds).toEqual(['012A']);
    expect(o.recordTypeNames).toEqual({ '012A': 'Basic' });
  });
});

describe('fields the seeder cannot or may not write', () => {
  const f = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
    name,
    label: name,
    type,
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...extra
  });
  // validFor bitmaps over [US, CA]: bit 0 = 0x80 ("gA=="), bit 1 = 0x40 ("QA==").
  const describe_: DescribeSObjectLike = {
    name: 'Account',
    label: 'Account',
    createable: true,
    fields: [
      f('Name', 'string'),
      f('Secret__c', 'encryptedstring', { custom: true, length: 20 }),
      f('Notes__c', 'textarea', { custom: true, extraTypeInfo: 'richtextarea' }),
      f('Total__c', 'currency', { custom: true, calculated: true, createable: false }),
      f('Hidden__c', 'string', { custom: true, createable: false }),
      f('Spot__c', 'location', { custom: true, createable: false }),
      f('Spot__Latitude__s', 'double', { custom: true, precision: 18, scale: 15 }),
      f('Blob__c', 'base64', { custom: true }),
      f('BillingCountry', 'string'),
      f('BillingState', 'string'),
      f('BillingCountryCode', 'picklist', {
        picklistValues: [
          { value: 'US', active: true },
          { value: 'CA', active: true }
        ]
      }),
      f('BillingStateCode', 'picklist', {
        dependentPicklist: true,
        controllerName: 'BillingCountryCode',
        picklistValues: [
          { value: 'NY', active: true, validFor: 'gA==' },
          { value: 'ON', active: true, validFor: 'QA==' }
        ]
      }),
      f('Active__c', 'boolean', { custom: true }),
      f('Tier__c', 'picklist', {
        custom: true,
        dependentPicklist: true,
        controllerName: 'Active__c',
        picklistValues: [
          { value: 'Gold', active: true, validFor: 'QA==' },
          { value: 'None', active: true, validFor: 'gA==' }
        ]
      })
    ]
  };
  const account = toSeedObject(describe_, new Set(['Account']));
  const byName = new Map(account.fields.map(x => [x.name, x]));

  it('fills encrypted text and rich text; skips formula, compound parent, base64 and code-derived text', () => {
    expect([...byName.keys()]).toEqual([
      'Name',
      'Secret__c',
      'Notes__c',
      'Spot__Latitude__s',
      'BillingCountryCode',
      'BillingStateCode',
      'Active__c',
      'Tier__c'
    ]);
    expect(byName.get('Secret__c')).toMatchObject({ kind: 'string', length: 20 });
    expect(byName.get('Notes__c')!.richText).toBe(true);
  });

  it('decodes dependent picklist rules from validFor, for picklist and checkbox controllers', () => {
    expect(byName.get('BillingStateCode')).toMatchObject({
      controller: 'BillingCountryCode',
      validFor: { NY: ['US'], ON: ['CA'] }
    });
    expect(byName.get('Tier__c')!.validFor).toEqual({ Gold: ['true'], None: ['false'] });
  });

  it('with fieldsInUse, keeps the controller of a used dependent picklist', () => {
    const o = toSeedObject(describe_, new Set(['Account']), new Set(['billingstatecode']));
    const names = o.fields.map(x => x.name);
    expect(names).toContain('BillingStateCode');
    expect(names).toContain('BillingCountryCode');
    expect(o.fields.find(x => x.name === 'BillingStateCode')!.controller).toBe('BillingCountryCode');
  });

  const dep = (extra: Record<string, unknown>, controllerExtra: Record<string, unknown> = {}): DescribeSObjectLike => ({
    name: 'Thing__c',
    label: 'Thing',
    createable: true,
    fields: [
      f('Region__c', 'picklist', {
        custom: true,
        picklistValues: [
          { value: 'A', active: true },
          { value: 'B', active: true }
        ],
        ...controllerExtra
      }),
      f('Zone__c', 'picklist', {
        custom: true,
        dependentPicklist: true,
        controllerName: 'Region__c',
        picklistValues: [{ value: 'Z', active: true, validFor: 'gA==' }],
        ...extra
      })
    ]
  });

  it('keeps the controller of a required dependent picklist the project does not reference', () => {
    const o = toSeedObject(dep({ nillable: false }), new Set(['Thing__c']), new Set(['other__c']));
    expect(o.fields.map(x => x.name)).toEqual(['Region__c', 'Zone__c']);
    expect(o.fields.find(x => x.name === 'Zone__c')!.controller).toBe('Region__c');
  });

  it('does not force the controller in for a non-writable dependent', () => {
    const o = toSeedObject(dep({ nillable: false, createable: false }), new Set(['Thing__c']), new Set(['zone__c']));
    expect(o.fields.map(x => x.name)).toEqual([]);
  });

  it('drops a dependent whose controller has no active values', () => {
    const o = toSeedObject(
      dep({ nillable: false }, { picklistValues: [{ value: 'A', active: false }] }),
      new Set(['Thing__c'])
    );
    expect(o.fields.map(x => x.name)).toEqual([]);
  });

  it('treats "__proto__" and "constructor" picklist values as plain keys', () => {
    const o = toSeedObject(
      {
        name: 'Thing__c',
        label: 'Thing',
        createable: true,
        fields: [
          f('Region__c', 'picklist', {
            picklistValues: [
              { value: '__proto__', active: true },
              { value: 'constructor', active: true }
            ]
          }),
          f('Zone__c', 'picklist', {
            dependentPicklist: true,
            controllerName: 'Region__c',
            picklistValues: [
              { value: '__proto__', active: true, validFor: 'gA==' },
              { value: 'constructor', active: true, validFor: 'QA==' }
            ]
          })
        ]
      },
      new Set(['Thing__c'])
    );
    const rules = o.fields.find(x => x.name === 'Zone__c')!.validFor!;
    expect(Object.prototype.hasOwnProperty.call(rules, '__proto__')).toBe(true);
    expect(rules['__proto__']).toEqual(['__proto__']);
    expect(rules['constructor']).toEqual(['constructor']);
  });

  it('warns about a required field of an unsupported kind and keeps the object', () => {
    const logger = createStubLogger();
    const o = toSeedObject(
      {
        name: 'Thing__c',
        label: 'Thing',
        createable: true,
        fields: [f('Name', 'string'), f('Big__c', 'long', { nillable: false }), f('Opt__c', 'long')]
      },
      new Set(['Thing__c']),
      undefined,
      logger
    );
    expect(o.fields.map(x => x.name)).toEqual(['Name']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('Thing__c.Big__c');
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('"long"');
  });

  it('does not add a non-createable controller and drops the dependency', () => {
    const o = toSeedObject(dep({}, { createable: false }), new Set(['Thing__c']), new Set(['zone__c']));
    expect(o.fields.map(x => x.name)).toEqual(['Zone__c']);
    expect(o.fields[0].controller).toBeUndefined();
    expect(o.fields[0].validFor).toBeUndefined();
  });
});

describe('int digits', () => {
  const run = (type: string, extra: Record<string, unknown>) =>
    toSeedObject(
      {
        name: 'X__c',
        label: 'X',
        createable: true,
        fields: [
          { name: 'N__c', label: 'N', type, createable: true, nillable: true, defaultedOnCreate: false, ...extra }
        ]
      },
      new Set()
    ).fields[0];
  it('uses digits for int when precision is 0', () => {
    expect(run('int', { digits: 9, precision: 0 }).precision).toBe(9);
  });
  it('keeps precision for int without digits', () => {
    expect(run('int', { precision: 7 }).precision).toBe(7);
  });
  it('leaves double alone', () => {
    expect(run('double', { digits: 9, precision: 18, scale: 2 }).precision).toBe(18);
  });
});

describe('buildSeedObjects person account record types', () => {
  const field = (name: string) => ({
    name,
    label: name,
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false
  });
  const rt = (recordTypeId: string) => ({ recordTypeId, available: true, master: false, active: true });
  const usage = {
    customObjects: [],
    standardObjects: ['Account'],
    definedObjects: [],
    fieldsInUse: new Map<string, Set<string>>()
  };
  const account = (withPerson: boolean): DescribeSObjectLike => ({
    name: 'Account',
    label: 'Account',
    createable: true,
    fields: [field('Name'), ...(withPerson ? [field('PersonEmail')] : [])],
    recordTypeInfos: [rt('012000000000001AAA'), rt('012000000000002AAA')]
  });
  const run = async (d: DescribeSObjectLike, query: jest.Mock) => {
    const logger = createStubLogger();
    const warn = jest.spyOn(logger, 'warn');
    const [obj] = await buildSeedObjects(
      { describe: jest.fn(async () => d), query } as unknown as Connection,
      usage,
      200,
      logger
    );
    return { obj, warn };
  };

  it('excludes person-type record types', async () => {
    const query = jest.fn(async () => ({ records: [{ Id: '012000000000002AAA' }] }));
    const { obj } = await run(account(true), query);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('IsPersonType = true'));
    expect(obj.recordTypeIds).toEqual(['012000000000001AAA']);
  });

  it('detects PersonEmail case-insensitively', async () => {
    const query = jest.fn(async () => ({ records: [] }));
    const d = { ...account(false), fields: [field('Name'), field('personemail')] };
    await run(d, query);
    expect(query).toHaveBeenCalled();
  });

  it('does not query without PersonEmail', async () => {
    const query = jest.fn();
    const { obj } = await run(account(false), query);
    expect(query).not.toHaveBeenCalled();
    expect(obj.recordTypeIds).toHaveLength(2);
  });

  it('keeps the unfiltered list and warns when the query fails', async () => {
    const query = jest.fn(async () => {
      throw new Error('boom');
    });
    const { obj, warn } = await run(account(true), query);
    expect(obj.recordTypeIds).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  it('leaves no record types when all are person types', async () => {
    const query = jest.fn(async () => ({
      records: [{ Id: '012000000000001AAA' }, { Id: '012000000000002AAA' }]
    }));
    const { obj } = await run(account(true), query);
    expect(obj.recordTypeIds).toEqual([]);
  });

  it('matches 15-char ids against 18-char describe ids', async () => {
    const query = jest.fn(async () => ({ records: [{ Id: '012000000000002' }] }));
    const { obj } = await run(account(true), query);
    expect(obj.recordTypeIds).toEqual(['012000000000001AAA']);
  });
});

describe('dependent picklist controllers', () => {
  const f = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
    name,
    label: name,
    type,
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...extra
  });
  const dependent = (extra: Record<string, unknown> = {}) =>
    f('Tier__c', 'picklist', {
      dependentPicklist: true,
      controllerName: 'Region__c',
      picklistValues: [
        { value: 'Gold', active: true, validFor: 'gA==' },
        { value: 'Basic', active: true, validFor: 'QA==' }
      ],
      ...extra
    });
  const region = (extra: Record<string, unknown> = {}) =>
    f('Region__c', 'picklist', {
      picklistValues: [
        { value: 'East', active: true },
        { value: 'West', active: true }
      ],
      ...extra
    });
  const build = (fields: DescribeSObjectLike['fields'], inUse: string[]) =>
    toSeedObject({ name: 'Acc__c', label: 'Acc', createable: true, fields }, new Set(), new Set(inUse));

  it('keeps the controller of a kept dependent even when the project does not use it', () => {
    const o = build([region(), dependent()], ['tier__c']);
    expect(o.fields.map(x => x.name)).toEqual(['Region__c', 'Tier__c']);
    expect(o.fields.find(x => x.name === 'Tier__c')).toMatchObject({
      controller: 'Region__c',
      validFor: { Gold: ['East'], Basic: ['West'] }
    });
  });

  it('keeps a required dependent and its unused controller', () => {
    const o = build([region(), dependent({ nillable: false })], []);
    expect(o.fields.map(x => x.name)).toEqual(['Region__c', 'Tier__c']);
  });

  it('does not keep the controller when the dependent itself is filtered out', () => {
    const o = build([region(), dependent()], []);
    expect(o.fields.map(x => x.name)).toEqual([]);
  });

  it('drops the dependency, not the dependent, when the controller is not createable', () => {
    const o = build([region({ createable: false }), dependent({ nillable: false })], []);
    const tier = o.fields.find(x => x.name === 'Tier__c')!;
    expect(o.fields.map(x => x.name)).toEqual(['Tier__c']);
    expect(tier.controller).toBeUndefined();
    expect(tier.validFor).toBeUndefined();
  });
});

describe('buildSeedObjects record type picklists', () => {
  const RT1 = '012000000000001AAA';
  const RT2 = '012000000000002AAA';
  const field = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    label: name,
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...extra
  });
  const pick = (name: string, values: string[], extra: Record<string, unknown> = {}) =>
    field(name, { type: 'picklist', picklistValues: values.map(value => ({ value, active: true })), ...extra });
  const rt = (recordTypeId: string) => ({ recordTypeId, available: true, master: false, active: true });
  const usage = (names: string[] = ['Case']) => ({
    customObjects: [],
    standardObjects: names,
    definedObjects: [],
    fieldsInUse: new Map([['case', new Set(['subject', 'status', 'origin'])]])
  });
  const caseDescribe = (ids: string[] = [RT1, RT2]): DescribeSObjectLike => ({
    name: 'Case',
    label: 'Case',
    createable: true,
    fields: [
      field('Subject'),
      pick('Status', ['New', 'Working', 'Closed'], { nillable: false }),
      pick('Origin', ['Web', 'Phone'])
    ],
    recordTypeInfos: ids.map(rt)
  });
  const mapping = (recordTypeId: string, lists: Record<string, string[]>) => ({
    recordTypeId,
    picklistsForRecordType: Object.entries(lists).map(([picklistName, vs]) => ({
      picklistName,
      picklistValues: vs.map(value => ({ value }))
    }))
  });
  const run = async (
    layouts: jest.Mock,
    describes: DescribeSObjectLike[] = [caseDescribe()],
    signal?: AbortSignal,
    options?: Parameters<typeof buildSeedObjects>[6]
  ) => {
    const logger = createStubLogger();
    const warn = jest.spyOn(logger, 'warn');
    const skipped: string[] = [];
    const objects = await buildSeedObjects(
      {
        describe: jest.fn(async (n: string) => describes.find(d => d.name.toLowerCase() === n)),
        sobject: jest.fn(() => ({ layouts }))
      } as unknown as Connection,
      usage(describes.map(d => d.name)),
      200,
      logger,
      signal,
      skipped,
      options
    );
    return { objects, warn, skipped };
  };

  it('narrows values per record type in describe order, and keeps unlisted fields whole', async () => {
    const layouts = jest.fn(async () => ({
      recordTypeMappings: [mapping(RT1, { Status: ['Closed', 'New'] }), mapping(RT2, { Status: ['Working'] })]
    }));
    const { objects } = await run(layouts);
    expect(objects[0].recordTypePicklists).toEqual({
      [RT1]: { Status: ['New', 'Closed'] },
      [RT2]: { Status: ['Working'] }
    });
    expect(objects[0].recordTypeIds).toEqual([RT1, RT2]);
    expect(objects[0].fields.find(f => f.name === 'Origin')!.picklistValues).toEqual(['Web', 'Phone']);
  });

  it('matches 15-char and 18-char ids', async () => {
    const layouts = jest.fn(async () => ({ recordTypeMappings: [mapping(RT1.slice(0, 15), { Origin: ['Phone'] })] }));
    const { objects } = await run(layouts);
    expect(objects[0].recordTypePicklists).toEqual({ [RT1]: { Origin: ['Phone'] } });
  });

  it('drops a record type whose required picklist ends up empty', async () => {
    const layouts = jest.fn(async () => ({
      recordTypeMappings: [mapping(RT1, { Status: [] }), mapping(RT2, { Status: ['New'] })]
    }));
    const { objects, warn } = await run(layouts);
    expect(objects[0].recordTypeIds).toEqual([RT2]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(RT1));
  });

  it('skips the object when every record type is dropped, and its required children with it', async () => {
    const child: DescribeSObjectLike = {
      name: 'Child__c',
      label: 'Child',
      createable: true,
      fields: [
        field('Name', { nillable: false }),
        field('Case__c', { type: 'reference', nillable: false, referenceTo: ['Case'] })
      ]
    };
    const layouts = jest.fn(async () => ({
      recordTypeMappings: [mapping(RT1, { Status: [] }), mapping(RT2, { Status: [] })]
    }));
    const { objects, warn, skipped } = await run(layouts, [caseDescribe(), child]);
    expect(objects.map(o => o.name)).toEqual(['child__c']);
    expect(skipped).toEqual(['case']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipping case'));
    expect(planSeedOrder(objects).dropped).toEqual(['child__c']);
  });

  it('warns and keeps the object unchanged when layouts() fails, without retrying', async () => {
    const layouts = jest.fn(async () => {
      throw new Error('layout boom');
    });
    const { objects, warn } = await run(layouts);
    expect(layouts).toHaveBeenCalledTimes(1);
    expect(objects[0].recordTypeIds).toEqual([RT1, RT2]);
    expect(objects[0].recordTypePicklists).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('layout boom'));
  });

  it('retries a transient layouts() failure once and uses the result', async () => {
    sleep.mockClear();
    let n = 0;
    const layouts = jest.fn(async () => {
      if (++n === 1) throw Object.assign(new Error('socket hang up'), { errorCode: 'ECONNRESET' });
      return { recordTypeMappings: [mapping(RT1, { Origin: ['Phone'] })] };
    });
    const { objects } = await run(layouts, [caseDescribe()], undefined, { sleep, retryDelayMs: 7 });
    expect(layouts).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(7, undefined);
    expect(objects[0].recordTypePicklists).toEqual({ [RT1]: { Origin: ['Phone'] } });
  });

  it('stops reading layouts after a session error and keeps all values', async () => {
    sleep.mockClear();
    const layouts = jest.fn(async () => {
      throw Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' });
    });
    const many = Array.from({ length: 6 }, (_, i) => ({ ...caseDescribe(), name: `Case${i}` }));
    const { objects, warn } = await run(layouts, many, undefined, { sleep });
    expect(layouts).toHaveBeenCalledTimes(5);
    expect(sleep).not.toHaveBeenCalled();
    expect(objects).toHaveLength(6);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Stopped reading record type picklists'));
  });

  it('makes no layouts() call without custom record types', async () => {
    const layouts = jest.fn();
    await run(layouts, [caseDescribe([])]);
    expect(layouts).not.toHaveBeenCalled();
  });

  it('makes no layouts() call once aborted', async () => {
    const layouts = jest.fn();
    const controller = new AbortController();
    const describe = jest.fn(async () => {
      controller.abort();
      return caseDescribe();
    });
    await buildSeedObjects(
      { describe, sobject: jest.fn(() => ({ layouts })) } as unknown as Connection,
      usage(),
      200,
      createStubLogger(),
      controller.signal
    );
    expect(layouts).not.toHaveBeenCalled();
  });
});

describe('required parent that cannot be seeded', () => {
  it('drops OpportunityLineItem when PricebookEntry is not in the seed set', () => {
    const oli: DescribeSObjectLike = {
      name: 'OpportunityLineItem',
      label: 'Opportunity Product',
      createable: true,
      fields: [
        {
          name: 'PricebookEntryId',
          label: 'Price Book Entry',
          type: 'reference',
          createable: true,
          nillable: false,
          defaultedOnCreate: false,
          referenceTo: ['PricebookEntry']
        }
      ]
    };
    const object = toSeedObject(oli, new Set(['opportunitylineitem']));
    expect(object.references).toEqual([{ field: 'PricebookEntryId', target: 'pricebookentry', required: true }]);
    expect(planSeedOrder([object]).dropped).toEqual(['opportunitylineitem']);
  });
});
