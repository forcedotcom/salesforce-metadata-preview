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
});
