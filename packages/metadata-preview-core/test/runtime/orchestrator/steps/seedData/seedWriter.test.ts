import { Connection } from '@salesforce/core';
import { planSeedOrder } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanner';
import { SeedObject, SeedRecord } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import {
  MAX_PICKLIST_RETRIES,
  WRITE_RETRIES,
  WriteOptions,
  isTransientError,
  writeSeedRecords
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedWriter';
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
        updated: 0,
        failed: 1,
        ids: [],
        records: [],
        failures: [{ index: 0, op: 'insert', message: 'No Parent record to link Main__c to' }],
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
        updated: 0,
        failed: 2,
        ids: ['Car__c-1'],
        records: [{ id: 'Car__c-1', values: { Name: 'ok' } }],
        failures: [
          { index: 1, op: 'insert', message: 'bad value' },
          { index: 2, op: 'insert', message: 'bad value' }
        ],
        firstError: 'bad value'
      }
    ]);
    expect(logger.info).toHaveBeenCalledWith('Seeded Car__c: 1 inserted, 2 failed');
    expect(logger.warn).toHaveBeenCalledWith('Seed Car__c first error: bad value');
  });

  it('scrubs secrets from the first error in the log', async () => {
    const connection = {
      sobject: () => ({
        create: jest.fn(async (records: unknown[]) =>
          records.map(() => ({ success: false, errors: [{ message: 'bad url https://x/?sid=SECRET123 end' }] }))
        )
      })
    } as unknown as Connection;
    const logger = createStubLogger();
    const objects = [obj('Car__c')];
    await writeSeedRecords(
      connection,
      planSeedOrder(objects),
      new Map(objects.map(o => [o.name, o])),
      new Map(Object.entries({ Car__c: rows('a') })),
      options,
      logger
    );
    const logged = (logger.warn as jest.Mock).mock.calls.map(c => String(c[0])).join('\n');
    expect(logged).toContain('Seed Car__c first error:');
    expect(logged).not.toContain('SECRET123');
    expect(logged).toContain('sid=');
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
    // The 250 rows never sent count as failed, so inserted + failed adds up to the 450 generated.
    expect(results[0].failed).toBe(250);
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

describe('duplicate value retries', () => {
  const accountObj = obj('Account', [], {
    fields: [
      { name: 'Name', label: 'Name', kind: 'string', required: true },
      { name: 'Code__c', label: 'Code', kind: 'string', required: false }
    ]
  });
  /** Rows with Code__c 'dup' fail as DUPLICATE_VALUE naming `fields`; everything else succeeds. */
  const run = async (fields: string[], regenerate: WriteOptions['regenerate']) => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    let n = 0;
    const connection = {
      sobject: () => ({
        create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
          calls.push(recs);
          return recs.map(r =>
            r.Code__c === 'dup'
              ? { success: false, errors: [{ statusCode: 'DUPLICATE_VALUE', message: 'dup', fields }] }
              : { success: true, id: `A-${++n}` }
          );
        })
      })
    } as unknown as Connection;
    const [r] = await writeSeedRecords(
      connection,
      planSeedOrder([accountObj]),
      new Map([['Account', accountObj]]),
      new Map([['Account', [{ Name: 'a', Code__c: 'dup' }]]]),
      { ...options, regenerate },
      createStubLogger()
    );
    return { r, calls };
  };

  it('regenerates only the duplicated field and retries once', async () => {
    const regenerate = jest.fn(() => ({ Code__c: 'fresh' }));
    const { r, calls } = await run(['Code__c'], regenerate);
    expect(regenerate).toHaveBeenCalledWith(accountObj, expect.objectContaining({ Name: 'a' }), ['Code__c']);
    expect(calls[1]).toEqual([{ Name: 'a', Code__c: 'fresh' }]);
    expect(r).toMatchObject({ inserted: 1, failed: 0 });
  });

  it('does not resend a duplicate row when regenerate returns the same value', async () => {
    const regenerate = jest.fn(() => ({ Code__c: 'dup' }));
    const { r, calls } = await run(['Code__c'], regenerate);
    expect(calls).toHaveLength(1);
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ inserted: 0, failed: 1, firstError: 'DUPLICATE_VALUE: dup [Code__c]' });
  });

  it('does not resend a duplicate row when regenerate returns nothing', async () => {
    const { r, calls } = await run(['Code__c'], () => ({}));
    expect(calls).toHaveLength(1);
    expect(r).toMatchObject({ inserted: 0, failed: 1, firstError: 'DUPLICATE_VALUE: dup [Code__c]' });
  });

  it('keeps the current behavior when the field is unknown', async () => {
    const regenerate = jest.fn();
    const { r, calls } = await run(['Missing__c'], regenerate);
    expect(calls).toHaveLength(1);
    expect(regenerate).not.toHaveBeenCalled();
    expect(r).toMatchObject({ inserted: 0, failed: 1, firstError: 'DUPLICATE_VALUE: dup [Missing__c]' });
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
    let n = 1;
    const regenerate = jest.fn(() => ({ Status: `Bad${++n}` }));
    const r = await go([{ Name: 'b', Status: 'Bad1' }], regenerate, {}, calls);
    expect(calls).toHaveLength(3);
    expect(regenerate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ inserted: 0, failed: 1, firstError: `${PL}: bad [Status]` });
  });

  it('does not resend a picklist row when regenerate returns nothing or the same value', async () => {
    for (const regenerate of [() => ({}), () => ({ Status: 'Bad1' })]) {
      const calls: Array<Array<Record<string, unknown>>> = [];
      const r = await go([{ Name: 'b', Status: 'Bad1' }], regenerate, {}, calls);
      expect(calls).toHaveLength(1);
      expect(r).toMatchObject({ inserted: 0, failed: 1, firstError: `${PL}: bad [Status]` });
    }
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

    it('does not log Linked when every update fails, and logs the count when some succeed', async () => {
      const objects = cycle();
      const link = async (updateImpl: Parameters<typeof withUpdate>[0]) => {
        const { connection } = withUpdate(updateImpl);
        const logger = createStubLogger();
        await writeSeedRecords(
          connection,
          planSeedOrder(objects),
          new Map(objects.map(o => [o.name, o])),
          new Map(Object.entries({ A: rows('a1', 'a2', 'a3'), B: rows('b1') })),
          options,
          logger
        );
        return (logger.info as jest.Mock).mock.calls.map(c => String(c[0])).filter(m => m.startsWith('Linked'));
      };
      expect(await link(c => c.records.map(() => ({ success: false, errors: [{ message: 'nope' }] })))).toEqual([]);
      expect(await link(c => c.records.map((_, i) => (i === 0 ? { success: true } : { success: false })))).toEqual([
        'Linked 1 A.B__c row(s) to B'
      ]);
    });

    it('survives a thrown update', async () => {
      const { connection } = withUpdate(() => {
        throw new Error('boom');
      });
      const results = await go(connection, cycle(), { A: rows('a1'), B: rows('b1') });
      expect(results.find(r => r.object === 'A')).toMatchObject({ linkFailed: 1, failed: 0 });
    });

    it('lists the lookups that did not fully link as pendingLinks, and none when all linked', async () => {
      const ok = withUpdate();
      const done = await go(ok.connection, cycle(), { A: rows('a1'), B: rows('b1') });
      expect(done.find(r => r.object === 'A')!.pendingLinks).toEqual([]);
      const bad = withUpdate(c => c.records.map(() => ({ success: false, errors: [{ message: 'nope' }] })));
      const failed = await go(bad.connection, cycle(), { A: rows('a1'), B: rows('b1') });
      expect(failed.find(r => r.object === 'A')!.pendingLinks).toEqual([{ field: 'B__c', target: 'B' }]);
      const noTarget = await go(withUpdate().connection, cycle(), { A: rows('a1') });
      expect(noTarget[0].pendingLinks).toEqual([{ field: 'B__c', target: 'B' }]);
    });

    it('sets the lookup on kept rows too after a top-up', async () => {
      const { connection, updates } = withUpdate();
      const results = await go(
        connection,
        cycle(),
        { A: rows('a1'), B: rows('b1') },
        {
          ...options,
          knownIds: new Map([['A', ['ka1', 'ka2']]])
        }
      );
      const [a, b] = [results.find(r => r.object === 'A')!, results.find(r => r.object === 'B')!];
      expect(updates[0].records).toEqual(['ka1', 'ka2', a.ids[0]].map(Id => ({ Id, B__c: b.ids[0] })));
      expect(a).toMatchObject({ linked: 3, pendingLinks: [] });
    });

    it('chains a self lookup across kept and new rows', async () => {
      const A = obj('A', [{ field: 'Parent__c', target: 'A', required: false }]);
      const { connection, updates } = withUpdate();
      const [r] = await go(connection, [A], { A: rows('a1') }, { ...options, knownIds: new Map([['A', ['ka1']]]) });
      expect(updates[0].records).toEqual([{ Id: 'ka1', Parent__c: r.ids[0] }]);
    });

    it('links the kept rows of an object in `relink` even when it wrote nothing this run', async () => {
      const { connection, updates } = withUpdate();
      const results = await go(
        connection,
        cycle(),
        { B: rows('b1') },
        {
          ...options,
          knownIds: new Map([['A', ['ka1', 'ka2']]]),
          relink: new Set(['A'])
        }
      );
      const [a, b] = [results.find(r => r.object === 'A')!, results.find(r => r.object === 'B')!];
      expect(updates).toHaveLength(1);
      expect(updates[0]).toEqual({
        object: 'A',
        records: ['ka1', 'ka2'].map(Id => ({ Id, B__c: b.ids[0] }))
      });
      expect(a).toMatchObject({ inserted: 0, updated: 0, failed: 0, linked: 2, pendingLinks: [] });
    });

    it('does not link an object that wrote nothing and is not in `relink`', async () => {
      const { connection, updates } = withUpdate();
      await go(connection, cycle(), { B: rows('b1') }, { ...options, knownIds: new Map([['A', ['ka1']]]) });
      expect(updates).toHaveLength(0);
    });

    it('leaves pendingLinks unset when the run is stopped before linking', async () => {
      const ctl = new AbortController();
      ctl.abort();
      const results = await go(
        withUpdate().connection,
        cycle(),
        { B: rows('b1') },
        {
          ...options,
          signal: ctl.signal,
          knownIds: new Map([['A', ['ka1']]]),
          relink: new Set(['A'])
        }
      );
      expect(results.every(r => r.pendingLinks === undefined)).toBe(true);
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

  describe('transient retry and per-row errors', () => {
    type Result = { success: boolean; id?: string; errors?: Array<{ message: string; statusCode?: string }> };
    const conn = (script: (op: string, rows: Array<Record<string, unknown>>, n: number) => Result[] | Error) => {
      const calls: Array<{ op: string; rows: Array<Record<string, unknown>> }> = [];
      let n = 0;
      const handle = (op: string) =>
        jest.fn(async (rows: Array<Record<string, unknown>>) => {
          calls.push({ op, rows });
          const out = script(op, rows, ++n);
          if (out instanceof Error) throw out;
          return out;
        });
      const connection = {
        sobject: () => ({ create: handle('create'), update: handle('update') })
      } as unknown as Connection;
      return { connection, calls };
    };
    const ok = (id: string): Result => ({ success: true, id });
    const lock: Result = { success: false, errors: [{ message: 'locked', statusCode: 'UNABLE_TO_LOCK_ROW' }] };
    const sleep = jest.fn(async (_ms: number): Promise<void> => undefined);
    const go = async (connection: Connection, recs: SeedRecord[], extra: Partial<WriteOptions> = {}) => {
      const logger = createStubLogger();
      const results = await writeSeedRecords(
        connection,
        planSeedOrder([obj('Car__c')]),
        new Map([['Car__c', obj('Car__c')]]),
        new Map([['Car__c', recs]]),
        { ...options, sleep, baseDelayMs: 10, ...extra },
        logger
      );
      return { results, logger };
    };

    beforeEach(() => sleep.mockClear());

    it('retries only the failed transient rows once, and the retry can succeed', async () => {
      const { connection, calls } = conn((_op, _rows, n) => (n === 1 ? [ok('a'), lock, ok('c')] : [ok('b')]));
      const { results } = await go(connection, rows('1', '2', '3'));
      expect(calls.map(c => c.rows.length)).toEqual([3, 1]);
      expect(calls[1].rows.map(r => r.Name)).toEqual(['2']);
      expect(sleep.mock.calls.map(c => c[0])).toEqual([10]);
      expect(results[0]).toMatchObject({ inserted: 3, failed: 0, ids: ['a', 'b', 'c'] });
      expect(results[0].records.map(r => r.values.Name)).toEqual(['1', '2', '3']);
    });

    it('gives up after one retry (2 calls) and records the code and message', async () => {
      const { connection, calls } = conn(() => [lock]);
      const { results, logger } = await go(connection, rows('1'));
      expect(WRITE_RETRIES).toBe(1);
      expect(calls).toHaveLength(2);
      expect(results[0].failures).toEqual([{ index: 0, op: 'insert', code: 'UNABLE_TO_LOCK_ROW', message: 'locked' }]);
      expect(results[0].firstErrorCode).toBe('UNABLE_TO_LOCK_ROW');
      expect(logger.warn).toHaveBeenCalledWith('Seed Car__c first error: UNABLE_TO_LOCK_ROW: locked');
    });

    it('does not retry a non-transient error', async () => {
      const { connection, calls } = conn(() => [
        { success: false, errors: [{ message: 'bad', statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' }] }
      ]);
      const { results } = await go(connection, rows('1'));
      expect(calls).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(results[0].failed).toBe(1);
    });

    it.each([
      ['ECONNRESET', 'read ECONNRESET'],
      ['ETIMEDOUT', 'read ETIMEDOUT'],
      [undefined, 'socket hang up'],
      ['ERROR_HTTP_503', 'Service Unavailable']
    ])('does not resend an insert that threw %s (%s), and records it without throwing', async (code, message) => {
      const err = Object.assign(new Error(message), { code });
      const { connection, calls } = conn(() => err);
      const { results } = await go(connection, rows('1', '2'));
      expect(calls).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(results[0]).toMatchObject({ inserted: 0, failed: 2, ...(code && { firstErrorCode: code }) });
    });

    it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
      'resends an insert once when it threw %s (it never reached the org)',
      async code => {
        const err = Object.assign(new Error(`connect ${code}`), { code });
        const { connection, calls } = conn((_o, _r, n) => (n === 1 ? err : [ok('a'), ok('b')]));
        const { results } = await go(connection, rows('1', '2'));
        expect(calls.map(c => c.op)).toEqual(['create', 'create']);
        expect(results[0]).toMatchObject({ inserted: 2, failed: 0 });
      }
    );

    it('logs a thrown insert as an unknown outcome, apart from a rejected row', async () => {
      const thrown = conn(() => new Error('socket hang up'));
      const a = await go(thrown.connection, rows('1', '2'));
      expect(a.logger.warn).toHaveBeenCalledWith(expect.stringContaining('may exist in the org'));
      expect(a.logger.warn).toHaveBeenCalledWith(expect.stringContaining('2 row(s)'));

      const rejected = conn(() => [{ success: false, errors: [{ message: 'bad', statusCode: 'X' }] }]);
      const b = await go(rejected.connection, rows('1'));
      expect(b.logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('may exist in the org'));
    });

    it('still retries an update that threw, and a rejected transient insert', async () => {
      const upd = conn((_o, _r, n) => (n === 1 ? new Error('socket hang up') : [ok('id1')]));
      const a = await go(upd.connection, rows('1'), { updateIds: new Map([['Car__c', ['id1']]]) });
      expect(upd.calls.map(c => c.op)).toEqual(['update', 'update']);
      expect(a.results[0]).toMatchObject({ updated: 1, failed: 0 });

      const rej = conn((_o, _r, n) => (n === 1 ? [lock] : [ok('a')]));
      const b = await go(rej.connection, rows('1'));
      expect(rej.calls.map(c => c.op)).toEqual(['create', 'create']);
      expect(b.results[0]).toMatchObject({ inserted: 1, failed: 0 });
    });

    it('stops retrying when aborted', async () => {
      const ac = new AbortController();
      const { connection, calls } = conn(() => [lock]);
      sleep.mockImplementationOnce(async () => {
        ac.abort();
      });
      await go(connection, rows('1'), { signal: ac.signal });
      expect(calls).toHaveLength(1);
    });

    it('classifies transient errors', () => {
      for (const [code, msg] of [
        ['UNABLE_TO_LOCK_ROW', 'x'],
        ['ETIMEDOUT', 'x'],
        ['ERROR_HTTP_503', 'x'],
        [undefined, 'Request timed out'],
        [undefined, 'socket hang up']
      ] as const)
        expect(isTransientError(code, msg)).toBe(true);
      for (const [code, msg] of [
        ['REQUIRED_FIELD_MISSING', 'missing'],
        // An org-wide limit stops the run (LIMIT_CODES); it is never retried.
        ['REQUEST_LIMIT_EXCEEDED', 'x'],
        ['ERROR_HTTP_404', 'nf'],
        [undefined, 'Apex trigger X caused an unexpected exception']
      ] as const)
        expect(isTransientError(code, msg)).toBe(false);
    });
  });

  describe('update by stored id', () => {
    it('updates rows that have a stored id and inserts the rest, never deleting', async () => {
      const calls: Array<{ op: string; rows: Array<Record<string, unknown>> }> = [];
      const connection = {
        sobject: () => ({
          update: jest.fn(async (rows: Array<Record<string, unknown>>) => {
            calls.push({ op: 'update', rows });
            return rows.map(r => ({ success: true, id: r.Id }));
          }),
          create: jest.fn(async (rows: Array<Record<string, unknown>>) => {
            calls.push({ op: 'create', rows });
            return rows.map((_r, i) => ({ success: true, id: `new${i}` }));
          }),
          destroy: jest.fn(),
          delete: jest.fn()
        })
      } as unknown as Connection;
      const results = await writeSeedRecords(
        connection,
        planSeedOrder([obj('Car__c')]),
        new Map([['Car__c', obj('Car__c')]]),
        new Map([['Car__c', rows('a', 'b', 'c')]]),
        { ...options, updateIds: new Map([['Car__c', ['id1', 'id2']]]) },
        createStubLogger()
      );
      expect(calls).toEqual([
        {
          op: 'update',
          rows: [
            { Id: 'id1', Name: 'a' },
            { Id: 'id2', Name: 'b' }
          ]
        },
        { op: 'create', rows: [{ Name: 'c' }] }
      ]);
      expect(results[0]).toMatchObject({ inserted: 1, updated: 2, failed: 0, ids: ['id1', 'id2', 'new0'] });
      expect(results[0].records[0]).toEqual({ id: 'id1', values: { Name: 'a' } });
    });

    it('sends no record type or lookups on an update, but still sends them on an insert', async () => {
      const Parent = obj('Parent');
      const Car = obj('Car__c', [{ field: 'Main__c', target: 'Parent', required: true }], {
        userReferences: ['Driver__c'],
        recordTypeIds: ['012A', '012B']
      });
      const calls: Array<{ op: string; rows: Array<Record<string, unknown>> }> = [];
      const connection = {
        sobject: () => ({
          update: jest.fn(async (recs: Array<Record<string, unknown>>) => {
            calls.push({ op: 'update', rows: recs });
            return recs.map(r => ({ success: true, id: r.Id }));
          }),
          create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
            calls.push({ op: 'create', rows: recs });
            return recs.map((_r, i) => ({ success: true, id: `new${i}` }));
          })
        })
      } as unknown as Connection;
      const results = await writeSeedRecords(
        connection,
        planSeedOrder([Parent, Car]),
        new Map([
          ['Parent', Parent],
          ['Car__c', Car]
        ]),
        new Map([['Car__c', rows('a', 'b')]]),
        { ...options, knownIds: new Map([['Parent', ['P1']]]), updateIds: new Map([['Car__c', ['id1']]]) },
        createStubLogger()
      );
      expect(calls).toEqual([
        { op: 'update', rows: [{ Id: 'id1', Name: 'a' }] },
        { op: 'create', rows: [{ Name: 'b', Driver__c: '005U', RecordTypeId: '012B', Main__c: 'P1' }] }
      ]);
      expect(results[0].records[0]).toEqual({ id: 'id1', values: { Name: 'a' } });
    });

    it('records an update failure with its id and keeps the other rows', async () => {
      const connection = {
        sobject: () => ({
          update: jest.fn(async () => [
            { success: false, errors: [{ message: 'locked', statusCode: 'ENTITY_IS_LOCKED' }] },
            { success: true, id: 'id2' }
          ])
        })
      } as unknown as Connection;
      const results = await writeSeedRecords(
        connection,
        planSeedOrder([obj('Car__c')]),
        new Map([['Car__c', obj('Car__c')]]),
        new Map([['Car__c', rows('a', 'b')]]),
        { ...options, updateIds: new Map([['Car__c', ['id1', 'id2']]]), sleep: async () => undefined },
        createStubLogger()
      );
      expect(results[0].failures).toEqual([
        { index: 0, op: 'update', id: 'id1', code: 'ENTITY_IS_LOCKED', message: 'locked' }
      ]);
      expect(results[0]).toMatchObject({ updated: 1, failed: 1 });
      expect(results[0].replacedIds).toBeUndefined();
    });

    describe('a stored id whose record is gone', () => {
      const run = async (
        code: string,
        createResult: (rows: Array<Record<string, unknown>>) => Array<Record<string, unknown>> = recs =>
          recs.map((_r, i) => ({ success: true, id: `new${i}` }))
      ) => {
        const calls: Array<{ op: string; rows: Array<Record<string, unknown>> }> = [];
        const connection = {
          sobject: () => ({
            update: jest.fn(async (recs: Array<Record<string, unknown>>) => {
              calls.push({ op: 'update', rows: recs });
              return recs.map(r =>
                r.Id === 'id1'
                  ? { success: false, errors: [{ message: 'gone', statusCode: code }] }
                  : { success: true, id: r.Id }
              );
            }),
            create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
              calls.push({ op: 'create', rows: recs });
              return createResult(recs);
            })
          })
        } as unknown as Connection;
        const logger = createStubLogger();
        const results = await writeSeedRecords(
          connection,
          planSeedOrder([obj('Car__c')]),
          new Map([['Car__c', obj('Car__c')]]),
          new Map([['Car__c', rows('a', 'b')]]),
          { ...options, updateIds: new Map([['Car__c', ['id1', 'id2']]]), sleep: async () => undefined },
          logger
        );
        return { calls, results, logger };
      };

      it.each(['ENTITY_IS_DELETED', 'INVALID_CROSS_REFERENCE_KEY'])(
        'inserts a fresh row for %s and reports the dead id as replaced',
        async code => {
          const { calls, results } = await run(code);
          expect(calls).toEqual([
            {
              op: 'update',
              rows: [
                { Id: 'id1', Name: 'a' },
                { Id: 'id2', Name: 'b' }
              ]
            },
            { op: 'create', rows: [{ Name: 'a' }] }
          ]);
          expect(results[0]).toMatchObject({
            inserted: 1,
            updated: 1,
            failed: 0,
            ids: ['id2', 'new0'],
            replacedIds: ['id1']
          });
          expect(results[0].failures).toEqual([]);
        }
      );

      it('builds the full insert row (record type, user and planned lookups) for a dead id', async () => {
        const Parent = obj('Parent');
        const Car = obj('Car__c', [{ field: 'Main__c', target: 'Parent', required: true }], {
          userReferences: ['Driver__c'],
          recordTypeIds: ['012A']
        });
        const calls: Array<{ op: string; rows: Array<Record<string, unknown>> }> = [];
        const connection = {
          sobject: () => ({
            update: jest.fn(async (recs: Array<Record<string, unknown>>) => {
              calls.push({ op: 'update', rows: recs });
              return [{ success: false, errors: [{ message: 'gone', statusCode: 'ENTITY_IS_DELETED' }] }];
            }),
            create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
              calls.push({ op: 'create', rows: recs });
              return recs.map((_r, i) => ({ success: true, id: `new${i}` }));
            })
          })
        } as unknown as Connection;
        await writeSeedRecords(
          connection,
          planSeedOrder([Parent, Car]),
          new Map([
            ['Parent', Parent],
            ['Car__c', Car]
          ]),
          new Map([['Car__c', rows('a')]]),
          { ...options, knownIds: new Map([['Parent', ['P1']]]), updateIds: new Map([['Car__c', ['id1']]]) },
          createStubLogger()
        );
        expect(calls).toEqual([
          { op: 'update', rows: [{ Id: 'id1', Name: 'a' }] },
          { op: 'create', rows: [{ Name: 'a', Driver__c: '005U', RecordTypeId: '012A', Main__c: 'P1' }] }
        ]);
      });

      it('keeps the dead id and counts one insert failure when the fresh insert fails', async () => {
        const { results } = await run('ENTITY_IS_DELETED', recs =>
          recs.map(() => ({ success: false, errors: [{ message: 'bad', statusCode: 'X' }] }))
        );
        expect(results[0].replacedIds).toBeUndefined();
        expect(results[0]).toMatchObject({ inserted: 0, updated: 1, failed: 1 });
        expect(results[0].failures).toEqual([{ index: 0, op: 'insert', code: 'X', message: 'bad' }]);
      });

      it('gives children the new id, never the dead one', async () => {
        const Parent = obj('Parent');
        const Child = obj('Child', [{ field: 'Main__c', target: 'Parent', required: true }]);
        const creates: Array<Array<Record<string, unknown>>> = [];
        const connection = {
          sobject: (name: string) => ({
            update: jest.fn(async () => [
              { success: false, errors: [{ message: 'gone', statusCode: 'ENTITY_IS_DELETED' }] }
            ]),
            create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
              if (name === 'Child') creates.push(recs);
              return recs.map(() => ({ success: true, id: name === 'Parent' ? 'P-new' : 'c0' }));
            })
          })
        } as unknown as Connection;
        await writeSeedRecords(
          connection,
          planSeedOrder([Parent, Child]),
          new Map([
            ['Parent', Parent],
            ['Child', Child]
          ]),
          new Map([
            ['Parent', rows('p1')],
            ['Child', rows('c1')]
          ]),
          {
            ...options,
            knownIds: new Map([['Parent', ['P-old']]]),
            updateIds: new Map([['Parent', ['P-old']]]),
            sleep: async () => undefined
          },
          createStubLogger()
        );
        expect(creates[0]).toEqual([{ Name: 'c1', Main__c: 'P-new' }]);
      });
    });

    it('keeps a parent whose update failed as a lookup target for its children', async () => {
      const Parent = obj('Parent');
      const Child = obj('Child', [{ field: 'Main__c', target: 'Parent', required: true }]);
      const creates: Array<Array<Record<string, unknown>>> = [];
      const connection = {
        sobject: (name: string) => ({
          update: jest.fn(async () => [
            { success: false, errors: [{ message: 'locked', statusCode: 'ENTITY_IS_LOCKED' }] }
          ]),
          create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
            if (name === 'Child') creates.push(recs);
            return recs.map((_r, i) => ({ success: true, id: `c${i}` }));
          })
        })
      } as unknown as Connection;
      const results = await writeSeedRecords(
        connection,
        planSeedOrder([Parent, Child]),
        new Map([
          ['Parent', Parent],
          ['Child', Child]
        ]),
        new Map([
          ['Parent', rows('p1')],
          ['Child', rows('c1')]
        ]),
        {
          ...options,
          knownIds: new Map([['Parent', ['P-old']]]),
          updateIds: new Map([['Parent', ['P-old']]]),
          sleep: async () => undefined
        },
        createStubLogger()
      );
      expect(results.find(r => r.object === 'Parent')).toMatchObject({ updated: 0, failed: 1 });
      expect(results.find(r => r.object === 'Child')).toMatchObject({ inserted: 1, failed: 0 });
      expect(creates[0]).toEqual([{ Name: 'c1', Main__c: 'P-old' }]);
    });

    it('keeps known ids available as lookup targets and counts kept parents', async () => {
      const Parent = obj('Parent');
      const Child = obj('Child', [{ field: 'Main__c', target: 'Parent', required: true }]);
      const { calls } = await run(
        [Parent, Child],
        { Child: rows('c1') },
        {
          ...options,
          knownIds: new Map([['Parent', ['P-known']]])
        }
      );
      expect(calls[0].records).toEqual([{ Name: 'c1', Main__c: 'P-known' }]);
    });
  });

  describe('skip and failure hooks', () => {
    it('skips objects in the skip map, including ones added by onObjectFailed', async () => {
      const A = obj('A');
      const B = obj('B', [{ field: 'A__c', target: 'A', required: false }]);
      const C = obj('C', [{ field: 'B__c', target: 'B', required: false }]);
      const skip = new Map<string, string>();
      const { calls, results } = await run(
        [A, B, C],
        { A: rows('bad'), B: rows('b'), C: rows('c') },
        {
          ...options,
          skip,
          onObjectFailed: (r, pending) => {
            if (r.object === 'A') for (const p of pending) skip.set(p, 'shared-failure');
          }
        }
      );
      expect(calls.map(c => c.object)).toEqual(['A']);
      expect(results.map(r => r.object)).toEqual(['A']);
    });

    it('does not call onObjectFailed for a clean object and survives a throwing hook', async () => {
      const hook = jest.fn(() => {
        throw new Error('boom');
      });
      const { logger, results } = await run([obj('A')], { A: rows('bad') }, { ...options, onObjectFailed: hook });
      expect(hook).toHaveBeenCalledWith(expect.objectContaining({ object: 'A' }), []);
      expect(results[0].failed).toBe(1);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('failure hook for A failed: boom'));
      const hook2 = jest.fn();
      await run([obj('A')], { A: rows('ok') }, { ...options, onObjectFailed: hook2 });
      expect(hook2).not.toHaveBeenCalled();
    });

    it('scrubs secrets from the error of a throwing failure hook', async () => {
      const hook = jest.fn(() => {
        throw new Error('hook failed https://x/?sid=SECRET123 end');
      });
      const { logger } = await run([obj('A')], { A: rows('bad') }, { ...options, onObjectFailed: hook });
      const logged = (logger.warn as jest.Mock).mock.calls.map(c => String(c[0])).join('\n');
      expect(logged).toContain('failure hook for A failed');
      expect(logged).not.toContain('SECRET123');
    });
  });
});

describe('short result arrays, timeout and org limits', () => {
  type Rec = Array<Record<string, unknown>>;
  const PL = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';
  const connectionWith = (createImpl: (object: string, recs: Rec, call: number) => Promise<unknown[]>) => {
    let call = 0;
    const calls: Array<{ object: string; recs: Rec }> = [];
    const connection = {
      sobject: (object: string) => ({
        create: jest.fn(async (recs: Rec) => {
          calls.push({ object, recs });
          return createImpl(object, recs, call++);
        })
      })
    } as unknown as Connection;
    return { connection, calls };
  };
  const write = async (
    connection: Connection,
    objects: SeedObject[],
    recs: Record<string, SeedRecord[]>,
    opts: WriteOptions = options
  ) => {
    const logger = createStubLogger();
    const results = await writeSeedRecords(
      connection,
      planSeedOrder(objects),
      new Map(objects.map(o => [o.name, o])),
      new Map(Object.entries(recs)),
      opts,
      logger
    );
    return { results, logger };
  };
  const ok = (id: string) => ({ success: true, id });
  const limit = (code: string) => ({ success: false, errors: [{ statusCode: code, message: 'limit hit' }] });

  it('counts rows missing from a short saved array as failed, and warns', async () => {
    const { connection } = connectionWith(async (_o, recs) => recs.slice(0, 2).map((_, i) => ok(`A-${i}`)));
    const { results, logger } = await write(connection, [obj('A')], { A: rows('a', 'b', 'c', 'd', 'e') });
    expect(results[0]).toMatchObject({ inserted: 2, failed: 3, firstError: 'no result returned' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('3 row(s) got no result'));
  });

  it('wraps a non-array create result as one result and fails the other rows', async () => {
    const { connection } = connectionWith(async () => ok('A-0') as unknown as unknown[]);
    const { results } = await write(connection, [obj('A')], { A: rows('a', 'b', 'c') });
    expect(results[0]).toMatchObject({ inserted: 1, failed: 2, firstError: 'no result returned' });
  });

  it('reads a string error in a save result', async () => {
    const { connection } = connectionWith(async (_o, recs) =>
      recs.map(() => ({ success: false, errors: ['plain text failure'] }))
    );
    const { results } = await write(connection, [obj('A')], { A: rows('a') });
    expect(results[0]).toMatchObject({ inserted: 0, failed: 1, firstError: 'plain text failure' });
  });

  it('counts rows missing from a short array on the picklist retry as failed', async () => {
    const pl = obj('Case', [], {
      fields: [
        { name: 'Name', label: 'Name', kind: 'string', required: true },
        { name: 'Status', label: 'Status', kind: 'picklist', required: false, picklistValues: ['New'] }
      ]
    });
    const { connection } = connectionWith(async (_o, recs, call) =>
      call === 0
        ? recs.map(() => ({ success: false, errors: [{ statusCode: PL, message: 'bad', fields: ['Status'] }] }))
        : [ok('Case-1')]
    );
    const { results, logger } = await write(
      connection,
      [pl],
      {
        Case: [
          { Name: 'a', Status: 'x' },
          { Name: 'b', Status: 'x' },
          { Name: 'c', Status: 'x' }
        ]
      },
      { ...options, regenerate: () => ({ Status: 'New' }) }
    );
    expect(results[0]).toMatchObject({ inserted: 1, failed: 2, firstError: 'no result returned' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('2 retried row(s) got no result'));
  });

  it('calls onObjectWritten for rows inserted before an abort', async () => {
    const ctl = new AbortController();
    const { connection } = connectionWith(async (_o, recs) => {
      ctl.abort();
      return recs.map((_, i) => ok(`A-${i}`));
    });
    const onObjectWritten = jest.fn();
    const { results } = await write(
      connection,
      [obj('A')],
      { A: rows('a') },
      {
        ...options,
        signal: ctl.signal,
        onObjectWritten
      }
    );
    expect(results[0].inserted).toBe(1);
    expect(onObjectWritten).toHaveBeenCalledTimes(1);
    expect(onObjectWritten).toHaveBeenCalledWith(expect.objectContaining({ object: 'A', inserted: 1 }));
  });

  it.each(['STORAGE_LIMIT_EXCEEDED', 'REQUEST_LIMIT_EXCEEDED'])(
    '%s on the first object: failed outcome shape, later objects skipped with the reason',
    async code => {
      const { connection, calls } = connectionWith(async (_o, recs) => recs.map(() => limit(code)));
      const { results } = await write(connection, [obj('A'), obj('B')], { A: rows('a', 'b'), B: rows('c', 'd', 'e') });
      expect(calls.map(c => c.object)).toEqual(['A']);
      expect(results[0]).toMatchObject({ object: 'A', inserted: 0, failed: 2 });
      expect(results[1]).toMatchObject({ object: 'B', inserted: 0, failed: 3, skipped: `Skipped: ${code}` });
    }
  );

  it('stops after a limit hit mid-run: earlier rows stay inserted (partial), the rest is skipped', async () => {
    const { connection, calls } = connectionWith(async (object, recs) =>
      object === 'A' ? recs.map((_, i) => ok(`A-${i}`)) : recs.map(() => limit('STORAGE_LIMIT_EXCEEDED'))
    );
    const { results } = await write(connection, [obj('A'), obj('B'), obj('C')], {
      A: rows('a'),
      B: rows('b'),
      C: rows('c', 'd')
    });
    expect(calls.map(c => c.object)).toEqual(['A', 'B']);
    expect(results.map(r => [r.object, r.inserted, r.failed])).toEqual([
      ['A', 1, 0],
      ['B', 0, 1],
      ['C', 0, 2]
    ]);
    expect(results[2].skipped).toContain('STORAGE_LIMIT_EXCEEDED');
  });

  it('stops later chunks of the same object on a limit', async () => {
    const { connection, calls } = connectionWith(async (_o, recs) => recs.map(() => limit('STORAGE_LIMIT_EXCEEDED')));
    const many = Array.from({ length: 450 }, (_, i) => ({ Name: `n${i}` }));
    const { results } = await write(connection, [obj('A')], { A: many });
    expect(calls).toHaveLength(1);
    expect(results[0].inserted).toBe(0);
    // 200 failed in the sent chunk, 250 never sent: all 450 are counted.
    expect(results[0].failed).toBe(450);
  });

  it('treats a thrown limit error as a limit and does not retry picklist rows', async () => {
    const { connection, calls } = connectionWith(async (object, _recs, call) => {
      if (call === 0) throw Object.assign(new Error('Request limit'), { errorCode: 'REQUEST_LIMIT_EXCEEDED' });
      return [ok(`${object}-1`)];
    });
    const { results } = await write(connection, [obj('A'), obj('B')], { A: rows('a'), B: rows('b') });
    expect(calls).toHaveLength(1);
    expect(results[1]).toMatchObject({ object: 'B', failed: 1, skipped: 'Skipped: REQUEST_LIMIT_EXCEEDED' });
  });

  it('does not retry picklist rows after a limit error in the same chunk', async () => {
    const pl = obj('Case', [], {
      fields: [{ name: 'Name', label: 'Name', kind: 'string', required: true }]
    });
    const { connection, calls } = connectionWith(async () => [
      { success: false, errors: [{ statusCode: PL, message: 'bad' }] },
      limit('REQUEST_LIMIT_EXCEEDED')
    ]);
    const { results } = await write(connection, [pl], { Case: rows('a', 'b') }, { ...options, regenerate: () => ({}) });
    expect(calls).toHaveLength(1);
    expect(results[0]).toMatchObject({ inserted: 0, failed: 2 });
  });
});

describe('error-code retries', () => {
  const caseObj = obj('Case', [{ field: 'AccountId', target: 'Account', required: false }], {
    fields: [
      { name: 'Name', label: 'Name', kind: 'string', required: true },
      { name: 'Subject', label: 'Subject', kind: 'string', required: true },
      { name: 'Note__c', label: 'Note', kind: 'string', required: false }
    ]
  });
  const account = obj('Account');

  /** Account rows succeed. Case rows with `Bad` set fail with `code` naming `fields`; others succeed. */
  const go = async (
    target: SeedObject,
    code: string,
    fields: string[],
    regenerate: WriteOptions['regenerate'],
    extra: Partial<WriteOptions> = {},
    row: SeedRecord = { Name: 'c', Subject: 's', Note__c: 'n', Bad: true }
  ) => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    let n = 0;
    const connection = {
      sobject: (name: string) => ({
        create: jest.fn(async (recs: Array<Record<string, unknown>>) => {
          if (name === 'Case') calls.push(recs);
          return recs.map(r =>
            name === 'Case' && r.Bad
              ? { success: false, errors: [{ statusCode: code, message: 'nope', fields }] }
              : { success: true, id: `${name}-${++n}` }
          );
        })
      })
    } as unknown as Connection;
    const objects = [account, target];
    const results = await writeSeedRecords(
      connection,
      planSeedOrder(objects),
      new Map(objects.map(o => [o.name, o])),
      new Map([
        ['Account', rows('a')],
        ['Case', [row]]
      ]),
      { ...options, regenerate, ...extra },
      createStubLogger()
    );
    return { r: results.find(x => x.object === 'Case')!, calls };
  };
  const fresh = (): SeedRecord => ({ Subject: 'fresh', Bad: undefined });

  it('REQUIRED_FIELD_MISSING on a planned ref sets it from the parent ids', async () => {
    // An optional lookup that was left unset (fill ratio 0) turns out to be required by the org.
    const { r, calls } = await go(caseObj, 'REQUIRED_FIELD_MISSING', ['AccountId'], undefined, {
      optionalLookupFillRatio: 0
    });
    expect(calls[0][0]).not.toHaveProperty('AccountId');
    expect(calls[1][0]).toMatchObject({ AccountId: 'Account-1' });
    expect(r.failed).toBe(1);
  });

  it('REQUIRED_FIELD_MISSING does not resend when regenerate changes nothing', async () => {
    for (const regenerate of [() => ({}), () => ({ Subject: 's' })]) {
      const { r, calls } = await go(caseObj, 'REQUIRED_FIELD_MISSING', ['Subject'], regenerate);
      expect(calls).toHaveLength(1);
      expect(r).toMatchObject({ inserted: 0, failed: 1 });
    }
  });

  it('REQUIRED_FIELD_MISSING on a field regenerates it once', async () => {
    const regenerate = jest.fn(fresh);
    const { r, calls } = await go(caseObj, 'REQUIRED_FIELD_MISSING', ['Subject'], regenerate);
    expect(regenerate).toHaveBeenCalledWith(caseObj, expect.objectContaining({ Name: 'c' }), ['Subject']);
    expect(calls[1]).toEqual([expect.objectContaining({ Subject: 'fresh' })]);
    expect(r).toMatchObject({ inserted: 1, failed: 0 });
  });

  it('FIELD_FILTER_VALIDATION_EXCEPTION drops an optional ref', async () => {
    const { r, calls } = await go(caseObj, 'FIELD_FILTER_VALIDATION_EXCEPTION', ['AccountId'], undefined);
    expect(calls[0][0]).toHaveProperty('AccountId');
    expect(calls[1][0]).not.toHaveProperty('AccountId');
    expect(r.inserted).toBe(0);
  });

  it('FIELD_FILTER_VALIDATION_EXCEPTION on a non-ref is not retried', async () => {
    const { r, calls } = await go(caseObj, 'FIELD_FILTER_VALIDATION_EXCEPTION', ['Subject'], jest.fn(fresh));
    expect(calls).toHaveLength(1);
    expect(r.failed).toBe(1);
  });

  it('does not retry FIELD_CUSTOM_VALIDATION_EXCEPTION', async () => {
    const regenerate = jest.fn(fresh);
    const { r, calls } = await go(caseObj, 'FIELD_CUSTOM_VALIDATION_EXCEPTION', ['Note__c'], regenerate);
    expect(calls).toHaveLength(1);
    expect(regenerate).not.toHaveBeenCalled();
    expect(r.failed).toBe(1);
  });

  it('does not retry an error that names no fields', async () => {
    const regenerate = jest.fn(fresh);
    const { r, calls } = await go(caseObj, 'REQUIRED_FIELD_MISSING', [], regenerate);
    expect(calls).toHaveLength(1);
    expect(regenerate).not.toHaveBeenCalled();
    expect(r.failed).toBe(1);
  });

  it('resends a row at most MAX_PICKLIST_RETRIES times and never inserts it twice', async () => {
    let n = 0;
    const { r, calls } = await go(caseObj, 'REQUIRED_FIELD_MISSING', ['Subject'], () => ({ Subject: `x${++n}` }));
    expect(calls).toHaveLength(1 + MAX_PICKLIST_RETRIES);
    expect(r).toMatchObject({ inserted: 0, failed: 1 });
    expect(r.firstError).toContain('REQUIRED_FIELD_MISSING');
  });

  it('a limit code still stops the run', async () => {
    const connection = {
      sobject: () => ({
        create: jest.fn(async (recs: unknown[]) =>
          recs.map(() => ({
            success: false,
            errors: [{ statusCode: 'STORAGE_LIMIT_EXCEEDED', message: 'full', fields: ['Subject'] }]
          }))
        )
      })
    } as unknown as Connection;
    const regenerate = jest.fn(fresh);
    await writeSeedRecords(
      connection,
      planSeedOrder([caseObj]),
      new Map([['Case', caseObj]]),
      new Map([['Case', rows('c')]]),
      { ...options, regenerate },
      createStubLogger()
    );
    expect(regenerate).not.toHaveBeenCalled();
  });
});
