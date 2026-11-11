import { Connection } from '@salesforce/core';
import { planSeedOrder } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanner';
import { SeedObject, SeedRecord } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import { WriteOptions, writeSeedRecords } from '../../../../../src/runtime/orchestrator/steps/seedData/seedWriter';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

const obj = (name: string, refs: SeedObject['references'] = [], extra: Partial<SeedObject> = {}): SeedObject => ({
  name,
  label: name,
  fields: [{ name: 'Name', label: 'Name', kind: 'string', required: true }],
  references: refs,
  ...extra
});

const rows = (...names: string[]): SeedRecord[] => names.map(Name => ({ Name }));

type Call = { object: string; records: Array<Record<string, unknown>>; options: unknown };

const makeConnection = (throwOn?: (call: Call) => boolean) => {
  let n = 0;
  const calls: Call[] = [];
  const connection = {
    sobject: (object: string) => ({
      create: jest.fn(async (records: Array<Record<string, unknown>>, options: unknown) => {
        const call = { object, records, options };
        calls.push(call);
        if (throwOn?.(call)) throw new Error('network down');
        return records.map(r =>
          r.Name === 'bad'
            ? { success: false, errors: [{ message: 'bad value' }] }
            : { success: true, id: `${object}-${++n}` }
        );
      })
    })
  } as unknown as Connection;
  return { connection, calls };
};

const options: WriteOptions = { userId: '005U', optionalLookupFillRatio: 1, random: () => 0 };

const run = async (
  objects: SeedObject[],
  records: Record<string, SeedRecord[]>,
  opts: WriteOptions = options,
  throwOn?: (call: Call) => boolean
) => {
  const plan = planSeedOrder(objects);
  const { connection, calls } = makeConnection(throwOn);
  const logger = createStubLogger();
  const results = await writeSeedRecords(
    connection,
    plan,
    new Map(objects.map(o => [o.name, o])),
    new Map(Object.entries(records)),
    opts,
    logger
  );
  return { calls, results, logger };
};

describe('writeSeedRecords', () => {
  it('inserts parents first and wires child lookups to the parent ids', async () => {
    const Parent = obj('Parent');
    const Child = obj('Child', [
      { field: 'Main__c', target: 'Parent', required: true },
      { field: 'Alt__c', target: 'Parent', required: false }
    ]);
    const { calls, results, logger } = await run([Child, Parent], {
      Parent: rows('p1', 'p2'),
      Child: rows('c1', 'c2', 'c3')
    });

    expect(calls.map(c => c.object)).toEqual(['Parent', 'Child']);
    expect(calls[1].records).toEqual([
      { Name: 'c1', Main__c: 'Parent-1', Alt__c: 'Parent-1' },
      { Name: 'c2', Main__c: 'Parent-2', Alt__c: 'Parent-1' },
      { Name: 'c3', Main__c: 'Parent-1', Alt__c: 'Parent-1' }
    ]);
    expect(results.map(r => ({ object: r.object, inserted: r.inserted, failed: r.failed, ids: r.ids }))).toEqual([
      { object: 'Parent', inserted: 2, failed: 0, ids: ['Parent-1', 'Parent-2'] },
      { object: 'Child', inserted: 3, failed: 0, ids: ['Child-3', 'Child-4', 'Child-5'] }
    ]);
    // Each inserted record carries its id and the values that were sent.
    expect(results[1].records[0]).toEqual({
      id: 'Child-3',
      values: { Name: 'c1', Main__c: 'Parent-1', Alt__c: 'Parent-1' }
    });
    expect(logger.info).toHaveBeenCalledWith('Seeded Parent: 2 inserted, 0 failed');
    expect(logger.info).toHaveBeenCalledWith('Seeded Child: 3 inserted, 0 failed');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('leaves an optional lookup empty when the ratio says so', async () => {
    const Parent = obj('Parent');
    const Child = obj('Child', [{ field: 'Alt__c', target: 'Parent', required: false }]);
    const { calls } = await run(
      [Parent, Child],
      { Parent: rows('p1'), Child: rows('c1') },
      {
        ...options,
        optionalLookupFillRatio: 0.5,
        random: () => 0.9
      }
    );
    expect(calls[1].records).toEqual([{ Name: 'c1' }]);
  });

  it('fails a row whose required parent has no record, without a create call for it', async () => {
    const Parent = obj('Parent');
    const Child = obj('Child', [{ field: 'Main__c', target: 'Parent', required: true }]);
    const { calls, results, logger } = await run([Parent, Child], { Child: rows('c1') });

    expect(calls).toEqual([]);
    expect(results).toEqual([
      {
        object: 'Child',
        inserted: 0,
        failed: 1,
        ids: [],
        records: [],
        firstError: 'No Parent record to link Main__c to'
      }
    ]);
    expect(logger.warn).toHaveBeenCalledWith('Seed Child first error: No Parent record to link Main__c to');
  });

  it('sets User lookups to the preview user and round-robins record types', async () => {
    const Car = obj('Car__c', [], { userReferences: ['Rep__c'], recordTypeIds: ['012A', '012B'] });
    const { calls } = await run([Car], { Car__c: rows('a', 'b', 'c') });
    expect(calls[0].records).toEqual([
      { Name: 'a', Rep__c: '005U', RecordTypeId: '012A' },
      { Name: 'b', Rep__c: '005U', RecordTypeId: '012B' },
      { Name: 'c', Rep__c: '005U', RecordTypeId: '012A' }
    ]);
  });

  it('leaves User lookups empty without a user id', async () => {
    const Car = obj('Car__c', [], { userReferences: ['Rep__c'] });
    const { calls } = await run([Car], { Car__c: rows('a') }, { ...options, userId: undefined });
    expect(calls[0].records).toEqual([{ Name: 'a' }]);
  });

  it('counts a failed row and logs its first error as text', async () => {
    const { results, logger } = await run([obj('Car__c')], { Car__c: rows('ok', 'bad', 'bad') });

    expect(results).toEqual([
      {
        object: 'Car__c',
        inserted: 1,
        failed: 2,
        ids: ['Car__c-1'],
        records: [{ id: 'Car__c-1', values: { Name: 'ok' } }],
        firstError: 'bad value'
      }
    ]);
    expect(logger.info).toHaveBeenCalledWith('Seeded Car__c: 1 inserted, 2 failed');
    expect(logger.warn).toHaveBeenCalledWith('Seed Car__c first error: bad value');
  });

  it('saves in chunks of 200 with allOrNone off', async () => {
    const names = Array.from({ length: 450 }, (_, i) => `n${i}`);
    const { calls, results } = await run([obj('Car__c')], { Car__c: rows(...names) });

    expect(calls.map(c => c.records.length)).toEqual([200, 200, 50]);
    for (const call of calls) expect(call.options).toEqual({ allOrNone: false });
    expect(results[0]).toMatchObject({ inserted: 450, failed: 0 });
  });

  it('counts a chunk whose create throws as failed, and keeps going', async () => {
    const names = Array.from({ length: 250 }, (_, i) => `n${i}`);
    const { calls, results, logger } = await run(
      [obj('Car__c')],
      { Car__c: rows(...names) },
      options,
      call => call.records.length === 200
    );

    expect(calls).toHaveLength(2);
    expect(results[0]).toMatchObject({ object: 'Car__c', inserted: 50, failed: 200, firstError: 'network down' });
    expect(results[0].ids).toHaveLength(50);
    expect(logger.warn).toHaveBeenCalledWith('Seed Car__c first error: network down');
  });

  it('skips an object with no records', async () => {
    const { calls, results } = await run([obj('Car__c')], {});
    expect(calls).toEqual([]);
    expect(results).toEqual([]);
  });

  it('keeps ids aligned with rows when a middle row fails', async () => {
    const { results } = await run([obj('Car__c')], { Car__c: rows('a', 'bad', 'c') });
    expect(results[0].records.map(r => r.values.Name)).toEqual(['a', 'c']);
    expect(results[0].ids).toEqual(['Car__c-1', 'Car__c-2']);
  });

  it('fills optional lookups at 0.7 by default', async () => {
    const Parent = obj('Parent');
    const Child = obj('Child', [{ field: 'Alt__c', target: 'Parent', required: false }]);
    const { calls } = await run(
      [Parent, Child],
      { Parent: rows('p1'), Child: rows('c1', 'c2') },
      {
        userId: '005U',
        random: (() => {
          const values = [0.5, 0, 0.8];
          let i = 0;
          return () => values[i++ % values.length];
        })()
      }
    );
    // c1: 0.5 < 0.7 so set (then 0 picks the parent); c2: 0.8 >= 0.7 so empty.
    expect(calls[1].records).toEqual([{ Name: 'c1', Alt__c: 'Parent-1' }, { Name: 'c2' }]);
  });
  it('calls onObjectWritten per object that got rows in, in plan order, and survives a throwing callback', async () => {
    const Parent = obj('Parent');
    const Child = obj('Child', [{ field: 'Alt__c', target: 'Parent', required: false }]);
    const seen: string[] = [];
    const { results, logger } = await run(
      [Parent, Child],
      { Parent: rows('p1'), Child: rows('bad') },
      {
        ...options,
        onObjectWritten: r => {
          seen.push(r.object);
          throw new Error('cb failed');
        }
      }
    );
    expect(seen).toEqual(['Parent']); // Child inserted nothing
    expect(results).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('cb failed'));
  });

  it('stops before the next object when aborted and returns the partial results', async () => {
    const controller = new AbortController();
    const objs = [obj('Parent'), obj('Child', [{ field: 'P__c', target: 'Parent', required: true }])];
    const { calls, results } = await run(
      objs,
      { Parent: rows('p1'), Child: rows('c1') },
      { ...options, signal: controller.signal, onObjectWritten: () => controller.abort() }
    );
    expect(results.map(r => r.object)).toEqual(['Parent']);
    expect(calls.map(c => c.object)).toEqual(['Parent']);
  });

  it('stops before the next chunk when aborted', async () => {
    const controller = new AbortController();
    const many = Array.from({ length: 450 }, (_, i) => `n${i}`);
    const plan = planSeedOrder([obj('Parent')]);
    const { connection, calls } = makeConnection();
    const sobject = connection.sobject.bind(connection);
    connection.sobject = ((name: string) => {
      const real = sobject(name);
      return {
        create: async (...a: unknown[]) => {
          controller.abort();
          return (real.create as (...x: unknown[]) => unknown)(...a);
        }
      };
    }) as unknown as Connection['sobject'];
    const results = await writeSeedRecords(
      connection,
      plan,
      new Map([['Parent', obj('Parent')]]),
      new Map([['Parent', rows(...many)]]),
      { ...options, signal: controller.signal },
      createStubLogger()
    );
    expect(calls).toHaveLength(1);
    expect(results[0].inserted).toBe(200);
  });

  it('does nothing when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { calls, results } = await run(
      [obj('Parent')],
      { Parent: rows('p1') },
      { ...options, signal: controller.signal }
    );
    expect(calls).toEqual([]);
    expect(results).toEqual([]);
  });

  it('fails every row once and never calls create when two required parents are missing', async () => {
    const A = obj('A');
    const B = obj('B');
    const Child = obj('Child', [
      { field: 'A__c', target: 'A', required: true },
      { field: 'B__c', target: 'B', required: true }
    ]);
    const { calls, results } = await run([A, B, Child], { Child: rows('c1', 'c2', 'c3') });
    expect(calls).toEqual([]);
    expect(results[0]).toMatchObject({ failed: 3, inserted: 0, firstError: 'No A record to link A__c to' });
  });

  it('fails all rows when a required parent has no ids even if an optional one exists', async () => {
    const Opt = obj('Opt');
    const Req = obj('Req');
    const Child = obj('Child', [
      { field: 'O__c', target: 'Opt', required: false },
      { field: 'R__c', target: 'Req', required: true }
    ]);
    const { calls, results } = await run([Opt, Req, Child], { Opt: rows('o'), Child: rows('c1', 'c2') });
    expect(calls.map(c => c.object)).toEqual(['Opt']);
    expect(results.find(r => r.object === 'Child')).toMatchObject({ failed: 2, inserted: 0 });
  });

  it('follows the fill ratio for optional refs with injected random', async () => {
    const Parent = obj('Parent');
    const Child = obj('Child', [{ field: 'Alt__c', target: 'Parent', required: false }]);
    const go = (r: number) =>
      run([Parent, Child], { Parent: rows('p'), Child: rows('c') }, { userId: '005U', random: () => r });
    expect((await go(0.1)).calls[1].records).toEqual([{ Name: 'c', Alt__c: 'Parent-1' }]);
    expect((await go(0.95)).calls[1].records).toEqual([{ Name: 'c' }]);
  });

  it('puts statusCode, message and fields in the error text', async () => {
    const { connection } = makeConnection();
    (connection as unknown as { sobject: unknown }).sobject = () => ({
      create: async () => [
        { success: false, errors: [{ statusCode: 'REQUIRED_FIELD_MISSING', message: 'Missing', fields: ['A', 'B'] }] },
        { success: false, errors: [{ errorCode: 'DUP', message: 'Dup' }] },
        { success: false, errors: [{}] }
      ]
    });
    const results = await writeSeedRecords(
      connection,
      planSeedOrder([obj('Car__c')]),
      new Map([['Car__c', obj('Car__c')]]),
      new Map([['Car__c', rows('a', 'b', 'c')]]),
      options,
      createStubLogger()
    );
    expect(results[0].firstError).toBe('REQUIRED_FIELD_MISSING: Missing [A, B]');
    expect(results[0].failed).toBe(3);
  });
});

describe('restricted picklist retries', () => {
  const picklistObj = obj('Case', [], {
    fields: [
      { name: 'Name', label: 'Name', kind: 'string', required: true },
      { name: 'Status', label: 'Status', kind: 'picklist', required: false, picklistValues: ['New', 'Open'] }
    ]
  });
  const PL = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';
  /** Rows with Status 'Bad*' fail with the picklist error; everything else succeeds. */
  const connectionFor = (calls: Array<Array<Record<string, unknown>>>) => {
    let n = 0;
    return {
      sobject: () => ({
        create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
          calls.push(recs);
          return recs.map(r =>
            String(r.Status).startsWith('Bad')
              ? { success: false, errors: [{ statusCode: PL, message: 'bad', fields: ['Status'] }] }
              : { success: true, id: `Case-${++n}` }
          );
        })
      })
    } as unknown as Connection;
  };
  const go = async (
    recs: SeedRecord[],
    regenerate: WriteOptions['regenerate'],
    extra: Partial<WriteOptions> = {},
    calls: Array<Array<Record<string, unknown>>> = []
  ) => {
    const plan = planSeedOrder([picklistObj]);
    const results = await writeSeedRecords(
      connectionFor(calls),
      plan,
      new Map([['Case', picklistObj]]),
      new Map([['Case', recs]]),
      { ...options, regenerate, ...extra },
      createStubLogger()
    );
    return results[0];
  };

  it('resends only the failed rows with new values and does not duplicate', async () => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    const regenerate = jest.fn(() => ({ Status: 'Open' }));
    const r = await go(
      [
        { Name: 'a', Status: 'New' },
        { Name: 'b', Status: 'Bad1' }
      ],
      regenerate,
      {},
      calls
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual([expect.objectContaining({ Name: 'b', Status: 'Open' })]);
    expect(regenerate).toHaveBeenCalledWith(picklistObj, expect.objectContaining({ Name: 'b' }), ['Status']);
    expect(r).toMatchObject({ inserted: 2, failed: 0 });
    expect(r.records.find(x => x.values.Name === 'b')?.values.Status).toBe('Open');
  });

  it('gives up after 2 retries and counts the row failed with the error text', async () => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    const regenerate = jest.fn(() => ({ Status: 'Bad2' }));
    const r = await go([{ Name: 'b', Status: 'Bad1' }], regenerate, {}, calls);
    expect(calls).toHaveLength(3);
    expect(regenerate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ inserted: 0, failed: 1, firstError: `${PL}: bad [Status]` });
  });

  it('does not retry without a regenerate callback', async () => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    const r = await go([{ Name: 'b', Status: 'Bad1' }], undefined, {}, calls);
    expect(calls).toHaveLength(1);
    expect(r.failed).toBe(1);
  });

  it('does not retry other errors', async () => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    const regenerate = jest.fn();
    const r = await go([{ Name: 'bad', Status: 'New' }], regenerate, {}, calls);
    expect(r.failed).toBe(0);
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('stops retrying once aborted, counting the row failed', async () => {
    const ctl = new AbortController();
    const regenerate = jest.fn(() => {
      ctl.abort();
      return { Status: 'Bad2' };
    });
    const calls: Array<Array<Record<string, unknown>>> = [];
    const r = await go([{ Name: 'b', Status: 'Bad1' }], regenerate, { signal: ctl.signal }, calls);
    expect(calls).toHaveLength(2);
    expect(r.failed).toBe(1);
  });

  it('retries each chunk separately and keeps chunks at 200 or fewer', async () => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    const recs = Array.from({ length: 250 }, (_, i) => ({ Name: `n${i}`, Status: i % 2 ? 'Bad1' : 'New' }));
    const r = await go(recs, () => ({ Status: 'Open' }), {}, calls);
    expect(r).toMatchObject({ inserted: 250, failed: 0 });
    expect(Math.max(...calls.map(c => c.length))).toBeLessThanOrEqual(200);
    expect(calls.map(c => c.length)).toEqual([200, 100, 50, 25]);
  });

  describe('deferred lookup second pass', () => {
    type Upd = { object: string; records: Array<Record<string, unknown>> };
    const cycle = () => [
      obj('A', [{ field: 'B__c', target: 'B', required: false }]),
      obj('B', [{ field: 'A__c', target: 'A', required: true }])
    ];
    const withUpdate = (updateImpl?: (call: Upd) => unknown) => {
      const base = makeConnection();
      const updates: Upd[] = [];
      const connection = {
        sobject: (object: string) => ({
          create: (base.connection as unknown as { sobject: (o: string) => { create: jest.Mock } }).sobject(object)
            .create,
          update: jest.fn(async (records: Array<Record<string, unknown>>) => {
            const call = { object, records };
            updates.push(call);
            return (updateImpl?.(call) as unknown) ?? records.map(() => ({ success: true }));
          })
        })
      } as unknown as Connection;
      return { connection, updates };
    };
    const go = async (conn: Connection, objects: SeedObject[], recs: Record<string, SeedRecord[]>, opts = options) =>
      writeSeedRecords(
        conn,
        planSeedOrder(objects),
        new Map(objects.map(o => [o.name, o])),
        new Map(Object.entries(recs)),
        opts,
        createStubLogger()
      );

    it('updates created rows by their own id with target ids, rotating', async () => {
      const { connection, updates } = withUpdate();
      const results = await go(connection, cycle(), { A: rows('a1', 'a2', 'a3'), B: rows('b1', 'b2') });
      const [a, b] = [results.find(r => r.object === 'A')!, results.find(r => r.object === 'B')!];
      expect(updates).toHaveLength(1);
      expect(updates[0].object).toBe('A');
      expect(updates[0].records).toEqual(a.ids.map((id, i) => ({ Id: id, B__c: b.ids[i % 2] })));
      expect(a).toMatchObject({ linked: 3, failed: 0 });
    });

    it('skips silently when the target has no created ids', async () => {
      const { connection, updates } = withUpdate();
      const results = await go(connection, cycle(), { A: rows('a1') });
      expect(updates).toHaveLength(0);
      expect(results[0].linked).toBeUndefined();
    });

    it('counts update failures as linkFailed, not failed, and never throws', async () => {
      const { connection } = withUpdate(c =>
        c.records.map(() => ({ success: false, errors: [{ statusCode: 'X', message: 'nope' }] }))
      );
      const { logger } = { logger: createStubLogger() };
      const objects = cycle();
      const results = await writeSeedRecords(
        connection,
        planSeedOrder(objects),
        new Map(objects.map(o => [o.name, o])),
        new Map(Object.entries({ A: rows('a1', 'a2'), B: rows('b1') })),
        options,
        logger
      );
      expect(results.find(r => r.object === 'A')).toMatchObject({ failed: 0, linkFailed: 2 });
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('X: nope'));
    });

    it('survives a thrown update', async () => {
      const { connection } = withUpdate(() => {
        throw new Error('boom');
      });
      const results = await go(connection, cycle(), { A: rows('a1'), B: rows('b1') });
      expect(results.find(r => r.object === 'A')).toMatchObject({ linkFailed: 1, failed: 0 });
    });

    it('chunks updates at 200 and stops on abort', async () => {
      const ctl = new AbortController();
      const { connection, updates } = withUpdate(c => {
        ctl.abort();
        return c.records.map(() => ({ success: true }));
      });
      const many = Array.from({ length: 250 }, (_, i) => ({ Name: `a${i}` }));
      const results = await go(connection, cycle(), { A: many, B: rows('b1') }, { ...options, signal: ctl.signal });
      expect(updates.map(u => u.records.length)).toEqual([200]);
      expect(results.find(r => r.object === 'A')!.linked).toBe(200);
    });

    it('self lookups chain record i to i+1 and leave the last row unset', async () => {
      const A = obj('A', [{ field: 'Parent__c', target: 'A', required: false }]);
      const one = withUpdate();
      await go(one.connection, [A], { A: rows('a1') });
      expect(one.updates).toHaveLength(0);
      const three = withUpdate();
      const [r] = await go(three.connection, [A], { A: rows('a1', 'a2', 'a3') });
      expect(three.updates[0].records).toEqual([
        { Id: r.ids[0], Parent__c: r.ids[1] },
        { Id: r.ids[1], Parent__c: r.ids[2] }
      ]);
      expect(r.linked).toBe(2);
    });

    it('stops before updating when aborted during the link pass', async () => {
      const ctl = new AbortController();
      const { connection, updates } = withUpdate();
      // Abort as soon as the last insert is done, i.e. just before linking starts.
      const objects = cycle();
      const results = await go(
        connection,
        objects,
        { A: rows('a1'), B: rows('b1') },
        {
          ...options,
          signal: ctl.signal,
          onObjectWritten: r => {
            if (r.object === 'B') ctl.abort();
          }
        }
      );
      expect(updates).toHaveLength(0);
      expect(results.find(r => r.object === 'A')!.linked).toBeUndefined();
    });
  });
});
