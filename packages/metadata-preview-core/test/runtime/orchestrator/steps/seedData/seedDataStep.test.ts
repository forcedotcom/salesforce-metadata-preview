import * as fs from 'node:fs';
import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Connection } from '@salesforce/core';
import { SetupContext } from '../../../../../src/runtime/orchestrator/contracts/setupContext';
import { computeSeedFingerprint } from '../../../../../src/runtime/orchestrator/steps/seedData/seedFingerprint';
import { SEED_PLAN_TAG } from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanWriter';
import {
  generateSeedRecords,
  regeneratePicklists
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator';
import { SeedDataStep } from '../../../../../src/runtime/orchestrator/steps/seedData/seedDataStep';
import { buildSeedObjects } from '../../../../../src/runtime/orchestrator/steps/seedData/seedSchema';
import { RECORDS_PER_OBJECT, SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import { scanProjectUsage } from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsage';
import {
  SeedWriteResult,
  WriteOptions,
  writeSeedRecords
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedWriter';
import { StepName } from '../../../../../src/runtime/orchestrator/steps/stepNameEnum';
import { PreviewOrgRecord } from '../../../../../src/sdk/previewStorage';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

jest.mock('../../../../../src/runtime/orchestrator/steps/seedData/seedUsage', () => ({
  ...jest.requireActual('../../../../../src/runtime/orchestrator/steps/seedData/seedUsage'),
  scanProjectUsage: jest.fn()
}));
jest.mock('../../../../../src/runtime/orchestrator/steps/seedData/seedSchema', () => ({
  buildSeedObjects: jest.fn()
}));
jest.mock('../../../../../src/runtime/orchestrator/steps/seedData/seedWriter', () => ({
  ...jest.requireActual('../../../../../src/runtime/orchestrator/steps/seedData/seedWriter'),
  writeSeedRecords: jest.fn()
}));
jest.mock('../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator', () => ({
  generateSeedRecords: jest.fn(() => new Map()),
  createFaker: jest.fn(() => ({})),
  regeneratePicklists: jest.fn(() => ({}))
}));

describe('SeedDataStep', () => {
  const mockScan = scanProjectUsage as jest.MockedFunction<typeof scanProjectUsage>;
  const mockBuild = buildSeedObjects as jest.MockedFunction<typeof buildSeedObjects>;
  const mockWrite = writeSeedRecords as jest.MockedFunction<typeof writeSeedRecords>;
  const mockRegenerate = regeneratePicklists as jest.MockedFunction<typeof regeneratePicklists>;
  const mockGenerate = generateSeedRecords as jest.MockedFunction<typeof generateSeedRecords>;

  let root: string;
  let query: jest.Mock;

  const usage = (
    customObjects: string[] = ['Car__c'],
    standardObjects: string[] = [],
    unseedable: Array<{ name: string; reason: string }> = []
  ) => ({
    customObjects,
    unseedable,
    standardObjects,
    definedObjects: customObjects,
    fieldsInUse: new Map(),
    objectUseCounts: new Map(),
    validationRules: new Map(),
    components: new Map(),
    flowLabels: new Map()
  });

  const seedObject = (name: string): SeedObject => ({
    name,
    label: name,
    fields: [{ name: 'Name', label: 'Name', kind: 'string', required: true }],
    references: []
  });

  const written = (object: string, id: string): SeedWriteResult => ({
    object,
    inserted: 1,
    updated: 0,
    failed: 0,
    ids: [id],
    records: [{ id, values: { Name: `${object} 1` } }],
    failures: []
  });

  const record = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dxx0000000001AAA',
    username: 'preview@example.com',
    recordId: 'a00xx0000000001AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    userId: '005xx0000000001AAA',
    ...overrides
  });

  const createContext = (overrides: Partial<SetupContext> = {}, rec: Partial<PreviewOrgRecord> = {}): SetupContext =>
    ({
      assignPermsets: true,
      uiService: { withProgress: jest.fn(async (_t: string, cb: () => Promise<unknown>) => cb()) },
      logger: createStubLogger(),
      storage: { list: jest.fn(), get: jest.fn(), save: jest.fn(async () => undefined), delete: jest.fn() },
      projectFiles: createNodeProjectFiles({
        getSourcePaths: jest.fn(async () => ({ fsPaths: [path.join(root, 'force-app')] })),
        getProjectRoot: async () => root
      }),
      results: new Map(),
      connection: { query } as unknown as Connection,
      record: record(rec),
      ...overrides
    }) as unknown as SetupContext;

  beforeEach(() => {
    jest.clearAllMocks();
    root = fs.mkdtempSync(path.join(tmpdir(), 'seed-step-'));
    fs.writeFileSync(path.join(root, 'sfdx-project.json'), '{}');
    fs.mkdirSync(path.join(root, 'force-app'));
    query = jest.fn();
    mockScan.mockResolvedValue(usage());
    mockGenerate.mockImplementation(
      (objs, counts) =>
        new Map(objs.map(o => [o.name, Array.from({ length: counts.get(o.name) ?? 0 }, (_, i) => ({ Name: `g${i}` }))]))
    );
    mockBuild.mockResolvedValue([seedObject('Car__c')]);
    mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
      const r = written('Car__c', 'a01xx0000000001AAA');
      await options.onObjectWritten?.(r);
      return [r];
    });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('has the seedData step name and a fixed record count of 6', () => {
    expect(new SeedDataStep().name).toBe(StepName.SeedData);
    expect(RECORDS_PER_OBJECT).toBe(6);
  });

  describe('shouldExecute', () => {
    it('requires connection and record', () => {
      const step = new SeedDataStep();
      expect(step.shouldExecute(createContext())).toBe(true);
      expect(step.shouldExecute(createContext({ connection: undefined }))).toBe(false);
      expect(step.shouldExecute(createContext({ record: undefined }))).toBe(false);
    });

    it('skips via the base class when constructed with enabled: false', async () => {
      const result = await new SeedDataStep({ enabled: false }).execute(createContext());
      expect(result.message).toBe('Step skipped (disabled)');
      expect(mockScan).not.toHaveBeenCalled();
    });
  });

  describe('execute', () => {
    it('does nothing when the project references no objects', async () => {
      mockScan.mockResolvedValue(usage([], []));
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      expect(mockBuild).not.toHaveBeenCalled();
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it('does nothing when no object is seedable', async () => {
      mockBuild.mockResolvedValue([]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it('uses the default cap of 200 objects, or the configured one', async () => {
      await new SeedDataStep().execute(createContext());
      expect(mockBuild).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        200,
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything()
      );
      await new SeedDataStep().execute(
        createContext({ stepConfigs: { seedData: { maxObjects: 7 } } } as Partial<SetupContext>)
      );
      expect(mockBuild).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        7,
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything()
      );
    });

    it('generates a fixed 6 records per object in en_US by default', async () => {
      mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Account')]);
      await new SeedDataStep().execute(createContext());
      const counts = mockGenerate.mock.calls[0][1];
      expect([...counts.entries()]).toEqual([
        ['Account', 6],
        ['Car__c', 6]
      ]);
      expect(mockGenerate.mock.calls[0][3]).toMatchObject({ locale: 'en_US' });
    });

    it('uses the injected locale provider', async () => {
      const localeProvider = jest.fn(async () => 'de_DE');
      const context = createContext();
      await new SeedDataStep(undefined, { localeProvider }).execute(context);
      expect(localeProvider).toHaveBeenCalledWith(context);
      expect(mockGenerate.mock.calls[0][3]).toMatchObject({ locale: 'de_DE' });
    });

    it('passes the preview user id to the writer and reports counts', async () => {
      const result = await new SeedDataStep().execute(createContext());
      expect(mockWrite.mock.calls[0][4]).toMatchObject({ userId: '005xx0000000001AAA' });
      expect(result.success).toBe(true);
      expect(result.message).toBe('Seeded 1 record(s), 0 failed');
    });

    it('writes a seed-plan file for the inserted object under the project root', async () => {
      await new SeedDataStep().execute(createContext());
      const file = path.join(fs.realpathSync(root), '.seed-plan', 'car__c.json');
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
        'preview-generated-seed-plan': true,
        version: 1,
        orgId: '00Dxx0000000001AAA',
        object: 'Car__c',
        fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
        records: [{ id: 'a01xx0000000001AAA', values: { Name: 'Car__c 1' } }]
      });
    });

    it('reports linked deferred lookups and records them by name in the plan file', async () => {
      mockBuild.mockResolvedValue([
        { ...seedObject('Car__c'), references: [{ field: 'Self__c', target: 'Car__c', required: false }] }
      ]);
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        const r = { ...written('Car__c', 'a01xx0000000001AAA'), linked: 1, linkFailed: 2 };
        await options.onObjectWritten?.(r);
        return [r];
      });
      const result = await new SeedDataStep().execute(createContext());
      expect(result.message).toBe('Seeded 1 record(s), 0 failed, 1 link update(s) applied, 2 failed');
      expect(result.data).toMatchObject({ outcome: 'succeeded', linked: 1, linkFailed: 2 });
      const file = path.join(fs.realpathSync(root), '.seed-plan', 'car__c.json');
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).deferredReferences).toEqual([
        { field: 'Self__c', target: 'Car__c' }
      ]);
    });

    it('writes no plan file when nothing was inserted', async () => {
      mockWrite.mockResolvedValue([
        { object: 'Car__c', inserted: 0, updated: 0, failed: 6, ids: [], records: [], failures: [] }
      ]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
    });

    it('does not overwrite a user-owned seed-plan file and still succeeds', async () => {
      fs.mkdirSync(path.join(root, '.seed-plan'));
      fs.writeFileSync(path.join(root, '.seed-plan', 'car__c.json'), '{"mine":true}');
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      expect(fs.readFileSync(path.join(root, '.seed-plan', 'car__c.json'), 'utf8')).toBe('{"mine":true}');
    });

    it('skips plan files when the host gives no project root', async () => {
      const lonely = fs.mkdtempSync(path.join(tmpdir(), 'seed-step-lonely-'));
      try {
        const context = createContext({
          projectFiles: createNodeProjectFiles({ getSourcePaths: jest.fn(async () => ({ fsPaths: [lonely] })) })
        } as Partial<SetupContext>);
        const result = await new SeedDataStep().execute(context);
        expect(result.success).toBe(true);
        expect(fs.readdirSync(lonely)).toEqual([]);
      } finally {
        fs.rmSync(lonely, { recursive: true, force: true });
      }
    });

    it('logs each unseedable object and passes them as caveats', async () => {
      mockScan.mockResolvedValue(usage(['Car__c'], [], [{ name: 'pricebookentry', reason: 'needs a standard price' }]));
      const context = createContext();
      const result = await new SeedDataStep().execute(context);
      expect(context.logger.child('x').info).toHaveBeenCalledWith(
        expect.stringContaining('pricebookentry: needs a standard price')
      );
      expect(result.detail).toEqual(['Not seeding pricebookentry: needs a standard price']);
    });

    it('logs and reports objects left out because every record type was dropped', async () => {
      mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, skipped) => {
        skipped?.push('Case');
        return [seedObject('Car__c')];
      });
      const context = createContext();
      const result = await new SeedDataStep().execute(context);
      expect(context.logger.child('x').info).toHaveBeenCalledWith('Not seeding Case: every record type was dropped');
      expect(result.detail).toEqual(['Not seeding Case: every record type was dropped']);
    });

    it('warns about objects dropped for a required lookup cycle', async () => {
      const a = { ...seedObject('A'), references: [{ field: 'B__c', target: 'B', required: true }] };
      const b = { ...seedObject('B'), references: [{ field: 'A__c', target: 'A', required: true }] };
      mockBuild.mockResolvedValue([a, b]);
      const context = createContext();
      await new SeedDataStep().execute(context);
      expect(context.logger.child('x').warn).toHaveBeenCalledWith(
        expect.stringContaining('required lookup cycle or unseedable parent')
      );
    });

    // The schema step is mocked here, so this covers only the step's own code: it never queries.
    it('makes no connection queries of its own (schema reads are mocked)', async () => {
      await new SeedDataStep().execute(createContext());
      expect(query).not.toHaveBeenCalled();
    });

    it('passes each object its run-level dedupe keys when regenerating picklists', async () => {
      const keys = new Set(['Name=a']);
      mockGenerate.mockImplementation((_o, _c, _l, options) => {
        options?.seenKeysByObject?.set('Car__c', keys);
        return new Map();
      });
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        options.regenerate?.(seedObject('Car__c'), { Name: 'a' }, ['Status']);
        return [written('Car__c', 'a01')];
      });
      await new SeedDataStep().execute(createContext());
      expect(mockRegenerate.mock.calls[0][4]).toBe(keys);
    });

    it('a second run starts from fresh state and seeds again', async () => {
      const step = new SeedDataStep();
      const first = await step.execute(createContext());
      const second = await step.execute(createContext());
      expect(mockWrite).toHaveBeenCalledTimes(2);
      expect(mockGenerate).toHaveBeenCalledTimes(2);
      expect(second.data).toEqual(first.data);
      expect(mockGenerate.mock.calls[0][3]?.seenKeysByObject).not.toBe(mockGenerate.mock.calls[1][3]?.seenKeysByObject);
    });

    it('counts rows the writer reported as failed from short result arrays', async () => {
      mockWrite.mockResolvedValue([
        {
          object: 'Car__c',
          inserted: 2,
          updated: 0,
          failed: 4,
          ids: [],
          records: [],
          failures: [],
          firstError: 'no result returned'
        }
      ]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 2, failed: 4 });
    });

    it('mixed results: inserted, failed and limit-skipped objects add up to a partial outcome', async () => {
      mockBuild.mockResolvedValue([seedObject('A'), seedObject('B'), seedObject('C')]);
      mockWrite.mockResolvedValue([
        written('A', 'a01'),
        { object: 'B', inserted: 0, updated: 0, failed: 6, ids: [], records: [], failures: [] },
        {
          object: 'C',
          inserted: 0,
          updated: 0,
          failed: 6,
          ids: [],
          records: [],
          failures: [],
          skipped: 'Skipped: STORAGE_LIMIT_EXCEEDED'
        }
      ]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 1, failed: 12 });
    });
  });

  describe('status', () => {
    const run = async (rec: Partial<PreviewOrgRecord> = {}) => {
      const context = createContext({}, rec);
      const result = await new SeedDataStep().execute(context);
      return { context, result };
    };
    it('seeded: inserted with zero failed', async () => {
      const { result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'succeeded', inserted: 1, failed: 0 });
    });

    it('partial: some inserted and some failed', async () => {
      mockWrite.mockResolvedValue([
        { object: 'Car__c', inserted: 4, updated: 0, failed: 2, ids: [], records: [], failures: [] }
      ]);
      const { result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 4, failed: 2 });
    });

    it('failed: nothing inserted with failures', async () => {
      mockWrite.mockResolvedValue([
        { object: 'Car__c', inserted: 0, updated: 0, failed: 6, ids: [], records: [], failures: [] }
      ]);
      const { result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'failed', inserted: 0, failed: 6 });
    });

    it('failed: an exception is swallowed, reported as success with status failed', async () => {
      mockBuild.mockRejectedValue(new Error('describe exploded'));
      const { result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ outcome: 'failed', succeeded: 0, failed: 0 });
    });

    it('skipped: no referenced objects', async () => {
      mockScan.mockResolvedValue(usage([], []));
      const { result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
    });

    it('skipped: no seedable objects', async () => {
      mockBuild.mockResolvedValue([]);
      const { result } = await run();
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
    });

    it('skipped: objects planned but nothing written', async () => {
      mockWrite.mockResolvedValue([
        { object: 'Car__c', inserted: 0, updated: 0, failed: 0, ids: [], records: [], failures: [] }
      ]);
      const { result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0, failed: 0 });
    });
  });

  describe('shortfall and dropped objects', () => {
    it('counts generation shortfall as failed and reports partial', async () => {
      mockGenerate.mockImplementation((_o, _c, _l, options) => {
        options?.onShortfall?.('Car__c', 6, 4);
        return new Map();
      });
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 1, failed: 2 });
    });

    it('reports failed when everything was dropped or short and nothing inserted', async () => {
      mockGenerate.mockImplementation((_o, _c, _l, options) => {
        options?.onShortfall?.('Car__c', 6, 0);
        return new Map();
      });
      mockWrite.mockResolvedValue([]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'failed', inserted: 0, failed: 6 });
    });

    const cyclePair = () => [
      { ...seedObject('A'), references: [{ field: 'B__c', target: 'B', required: true }] },
      { ...seedObject('B'), references: [{ field: 'A__c', target: 'A', required: true }] }
    ];

    // Every object on a required cycle is dropped.
    it('counts an object dropped for a lookup cycle as failed, once', async () => {
      mockGenerate.mockImplementation(() => new Map());
      mockBuild.mockResolvedValue(cyclePair());
      mockWrite.mockResolvedValue([]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'failed', inserted: 0, failed: 12 });
    });

    it('does not generate records for dropped objects, so their shortfall is never added', async () => {
      mockBuild.mockResolvedValue([...cyclePair(), seedObject('Car__c')]);
      // Every object handed to the generator comes up 2 short.
      mockGenerate.mockImplementation((objects, _c, _l, options) => {
        for (const o of objects) options?.onShortfall?.(o.name, 6, 4);
        return new Map();
      });
      const result = await new SeedDataStep().execute(createContext());
      expect(mockGenerate.mock.calls[0][0].map(o => o.name)).toEqual(['Car__c']);
      expect([...mockGenerate.mock.calls[0][1].keys()]).toEqual(['Car__c']);
      // Shortfall 2 for Car__c, plus dropped A and B once each (12); their would-be shortfall is not added.
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 1, failed: 14 });
    });
  });

  describe('abort', () => {
    it('uses a 5 minute timeout', () => {
      expect((new SeedDataStep() as unknown as { config: { timeout: number } }).config.timeout).toBe(5 * 60 * 1000);
    });

    it('aborts the running writer when the timeout fires', async () => {
      jest.useFakeTimers();
      try {
        let signal: AbortSignal | undefined;
        mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
          signal = options.signal;
          return new Promise(() => undefined);
        });
        const context = createContext();
        const pending = new SeedDataStep().execute(context);
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 10);
        const result = await pending;
        expect(signal?.aborted).toBe(true);
        expect(result.success).toBe(true);
        expect(result.data).toMatchObject({ outcome: 'failed' });
        // Nothing was written after the abort: no plan files, no further writer calls.
        expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
        expect(mockWrite).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('gives two contexts independent signals', async () => {
      const signals: AbortSignal[] = [];
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        signals.push(options.signal!);
        return [written('Car__c', 'a01')];
      });
      const step = new SeedDataStep();
      const first = new AbortController();
      const second = new AbortController();
      await step.execute(createContext({ signal: first.signal }));
      await step.execute(createContext({ signal: second.signal }));
      expect(signals).toHaveLength(2);
      expect(signals[0]).not.toBe(signals[1]);
      // Cancelling the first run's signal reaches only the first writer's signal.
      first.abort();
      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);
    });

    it.each(['scan', 'schema'])('stops before the writer when aborted after %s', async phase => {
      jest.useFakeTimers();
      try {
        const late = <T>(value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), 5 * 60 * 1000 + 5));
        if (phase === 'scan') mockScan.mockImplementation(() => late(usage()));
        else mockBuild.mockImplementation(() => late([seedObject('Car__c')]));
        const context = createContext();
        const pending = new SeedDataStep().execute(context);
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 50);
        const result = await pending;
        expect(result.success).toBe(true);
        expect(result.data).toMatchObject({ outcome: 'failed' });
        expect(mockWrite).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('abort before generate', () => {
    it('skips generate and write when aborted while resolving the locale', async () => {
      jest.useFakeTimers();
      try {
        const localeProvider = jest.fn(
          () => new Promise<string>(resolve => setTimeout(() => resolve('en_US'), 5 * 60 * 1000 + 5))
        );
        const pending = new SeedDataStep(undefined, { localeProvider }).execute(createContext());
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 50);
        const result = await pending;
        expect(result.success).toBe(true);
        expect(result.data).toMatchObject({ outcome: 'failed' });
        expect(mockGenerate).not.toHaveBeenCalled();
        expect(mockWrite).not.toHaveBeenCalled();
        expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('logger tagging', () => {
    it('passes the step-tagged logger to every seed phase', async () => {
      const context = createContext();
      const tagged = createStubLogger();
      (context.logger.child as jest.Mock).mockImplementation(() => tagged);
      await new SeedDataStep().execute(context);
      expect(context.logger.child).toHaveBeenCalledWith('SeedDataStep');
      expect(mockScan.mock.calls[0][2]).toBe(tagged);
      expect(mockBuild.mock.calls[0][3]).toBe(tagged);
      expect(mockGenerate.mock.calls[0][2]).toBe(tagged);
      expect(mockWrite.mock.calls[0][5]).toBe(tagged);
    });
  });

  describe('afterExecute / errors', () => {
    it('swallows errors and reports success', async () => {
      mockBuild.mockRejectedValue(new Error('describe exploded'));
      const context = createContext();
      const result = await new SeedDataStep().execute(context);
      expect(result.success).toBe(true);
      expect(result.message).toBe('Data seeding failed');
      expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining('describe exploded'));
    });
  });

  it('runs by default and skips when the host config sets enabled: false', () => {
    const step = new SeedDataStep();
    expect(step.shouldExecute(createContext())).toBe(true);
    const off = createContext({ stepConfigs: { seedData: { enabled: false } } });
    expect(step.shouldExecute(off)).toBe(false);
    const on = createContext({ stepConfigs: { seedData: { enabled: true } } });
    expect(step.shouldExecute(on)).toBe(true);
  });

  it('reports outcome skipped with zero counters when nothing is in use', async () => {
    mockBuild.mockResolvedValue([]);
    const result = await new SeedDataStep().execute(createContext());
    expect(result.data).toMatchObject({ outcome: 'skipped', succeeded: 0, failed: 0 });
  });

  it('reports outcome failed when every describe fails', async () => {
    mockBuild.mockImplementation(async conn => {
      await (conn as unknown as Connection).describe('Car__c').catch(() => undefined);
      return [];
    });
    const describe = jest.fn().mockRejectedValue(new Error('down'));
    const result = await new SeedDataStep().execute(
      createContext({ connection: { query, describe } as unknown as Connection })
    );
    expect(result.data).toMatchObject({ outcome: 'failed' });
  });

  it('passes a run-wide context.signal to the scan and the build', async () => {
    mockBuild.mockResolvedValue([]);
    const ctrl = new AbortController();
    await new SeedDataStep().execute(createContext({ signal: ctrl.signal }));
    const scanSignal = mockScan.mock.calls.at(-1)?.[3] as AbortSignal;
    const buildSignal = mockBuild.mock.calls.at(-1)?.[4] as AbortSignal;
    expect(scanSignal.aborted).toBe(false);
    ctrl.abort();
    expect(scanSignal.aborted).toBe(true);
    expect(buildSignal.aborted).toBe(true);
  });

  it('keeps the pipeline successful and reports outcome failed when doExecute throws', async () => {
    const step = new SeedDataStep();
    jest
      .spyOn(step as unknown as { doExecute: () => Promise<unknown> }, 'doExecute')
      .mockRejectedValue(new Error('boom'));
    const result = await step.execute(createContext());
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ outcome: 'failed', succeeded: 0, failed: 0 });
    expect(result.message).toBe('Data seeding failed');
  });

  it('logs the failure reason with session tokens scrubbed, not in the result message', async () => {
    const step = new SeedDataStep();
    jest
      .spyOn(step as unknown as { doExecute: () => Promise<unknown> }, 'doExecute')
      .mockRejectedValue(new Error('bad Bearer abc123secret'));
    const context = createContext();
    const result = await step.execute(context);
    expect(result.message).not.toContain('abc123secret');
    const logged = JSON.stringify((context.logger.warn as jest.Mock).mock.calls);
    expect(logged).toContain('REDACTED');
    expect(logged).not.toContain('abc123secret');
  });

  describe('re-seed cases', () => {
    const fpOf = (name: string) => computeSeedFingerprint(seedObject(name), { locale: 'en_US' });
    // Plan ids must be valid 15 character ids and org ids valid, or the reader drops them.
    const oldId = (i: number) => `001xx000000old${i}`;
    const newId = (name: string, i: number) =>
      `001new${name.replace(/_/g, '').slice(0, 5).padEnd(5, 'x')}${String(i).padStart(4, '0')}`;
    const OLD_ORG = '00Dxx0000000002AAA';
    const planFile = (name: string) => path.join(root, '.seed-plan', `${name.toLowerCase()}.json`);
    const storePlan = (name: string, extra: Record<string, unknown> = {}, n = 6) => {
      fs.mkdirSync(path.join(root, '.seed-plan'), { recursive: true });
      fs.writeFileSync(
        planFile(name),
        JSON.stringify({
          [SEED_PLAN_TAG]: true,
          version: 1,
          object: name,
          orgId: '00Dxx0000000001AAA',
          fingerprint: fpOf(name),
          records: Array.from({ length: n }, (_, i) => ({
            id: oldId(i),
            values: { Name: `saved${i}`, Parent__c: 'OLDP' }
          })),
          ...extra
        })
      );
    };
    const readPlan = (name: string) => JSON.parse(fs.readFileSync(planFile(name), 'utf8'));
    const result = (object: string, ids: string[]): SeedWriteResult => ({
      object,
      inserted: ids.length,
      updated: 0,
      failed: 0,
      ids,
      records: ids.map(id => ({ id, values: { Name: id } })),
      failures: []
    });
    const echoWrite = () =>
      mockWrite.mockImplementation(async (_c, plan, _o, rows, options: WriteOptions) => {
        const out: SeedWriteResult[] = [];
        for (const name of plan.order) {
          const n = rows.get(name)?.length ?? 0;
          if (n === 0) continue;
          const r = result(
            name,
            Array.from({ length: n }, (_, i) => newId(name, i))
          );
          await options.onObjectWritten?.(r);
          out.push(r);
        }
        return out;
      });
    const run = () => new SeedDataStep().execute(createContext());
    const rowsFor = (name: string) => mockWrite.mock.calls[0][3].get(name);

    beforeEach(() => echoWrite());

    it('case 1: same org and fingerprint with 6 rows skips the whole run and leaves the plan alone', async () => {
      storePlan('Car__c');
      const before = fs.readFileSync(planFile('Car__c'), 'utf8');
      const result = await run();
      expect(mockWrite).not.toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0, seeded: 0, failedObjects: 0, skipped: 0 });
      expect(fs.readFileSync(planFile('Car__c'), 'utf8')).toBe(before);
    });

    it('case 1 top-up: inserts only the missing rows and keeps the stored ids as lookup targets', async () => {
      storePlan('Car__c', {}, 4);
      await run();
      expect(rowsFor('Car__c')).toHaveLength(2);
      expect(mockWrite.mock.calls[0][4].knownIds?.get('Car__c')).toEqual([0, 1, 2, 3].map(oldId));
      expect(readPlan('Car__c').records.map((r: { id: string }) => r.id)).toEqual([
        ...[0, 1, 2, 3].map(oldId),
        newId('Car__c', 0),
        newId('Car__c', 1)
      ]);
    });

    it('case 2: other org, same fingerprint inserts the saved values and writes new ids and orgId', async () => {
      storePlan('Car__c', { orgId: OLD_ORG });
      await run();
      expect(rowsFor('Car__c')).toEqual(
        Array.from({ length: 6 }, (_, i) => ({ Name: `saved${i}`, Parent__c: 'OLDP' }))
      );
      const stored = readPlan('Car__c');
      expect(stored.orgId).toBe('00Dxx0000000001AAA');
      expect(stored.records[0].id).toBe(newId('Car__c', 0));
    });

    it('case 3: no plan generates and inserts a full set and writes the plan', async () => {
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(readPlan('Car__c')).toMatchObject({ fingerprint: fpOf('Car__c') });
    });

    it('case 3: a plan without a fingerprint is regenerated', async () => {
      storePlan('Car__c', { fingerprint: undefined });
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(mockWrite.mock.calls[0][4].updateIds?.size).toBe(0);
    });

    it('case 4: same org, new fingerprint regenerates and updates the stored ids', async () => {
      storePlan('Car__c', { fingerprint: 'stale' }, 4);
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(mockWrite.mock.calls[0][4].updateIds?.get('Car__c')).toEqual([0, 1, 2, 3].map(oldId));
    });

    it('case 4b: other org and new fingerprint inserts everything, no updates', async () => {
      storePlan('Car__c', { fingerprint: 'stale', orgId: OLD_ORG });
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(mockWrite.mock.calls[0][4].updateIds?.size).toBe(0);
    });

    it('case 5: a plan without orgId is treated as another org', async () => {
      storePlan('Car__c', { orgId: undefined });
      await run();
      expect(rowsFor('Car__c')).toEqual(
        Array.from({ length: 6 }, (_, i) => ({ Name: `saved${i}`, Parent__c: 'OLDP' }))
      );
    });

    it('combo: a full object is skipped while a new one seeds; plans stay per object', async () => {
      mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Boat__c')]);
      storePlan('Car__c');
      const before = fs.readFileSync(planFile('Car__c'), 'utf8');
      const out = await run();
      expect(rowsFor('Car__c')).toBeUndefined();
      expect(rowsFor('Boat__c')).toHaveLength(6);
      expect(fs.readFileSync(planFile('Car__c'), 'utf8')).toBe(before);
      expect(readPlan('Boat__c').records).toHaveLength(6);
      expect(out.data).toMatchObject({ outcome: 'succeeded', seeded: 1 });
    });

    it('a parent fingerprint change does not touch its child', async () => {
      mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Boat__c')]);
      storePlan('Car__c', { fingerprint: 'stale' });
      storePlan('Boat__c');
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(rowsFor('Boat__c')).toBeUndefined();
    });

    it('never writes a plan for an object with zero successes and leaves a failed object plan alone', async () => {
      storePlan('Car__c', { fingerprint: 'stale' });
      const before = fs.readFileSync(planFile('Car__c'), 'utf8');
      mockWrite.mockResolvedValue([
        { object: 'Car__c', inserted: 0, updated: 0, failed: 6, ids: [], records: [], failures: [] }
      ]);
      const out = await run();
      expect(out.success).toBe(true);
      expect(out.data).toMatchObject({ outcome: 'failed', failedObjects: 1, seeded: 0 });
      expect(fs.readFileSync(planFile('Car__c'), 'utf8')).toBe(before);
    });

    it('describe-unavailable: counts the skipped object and leaves its plan alone', async () => {
      storePlan('Car__c');
      mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, _t, options) => {
        options?.onDescribeUnavailable?.('Car__c');
        return [seedObject('Boat__c')];
      });
      const before = fs.readFileSync(planFile('Car__c'), 'utf8');
      const out = await run();
      expect(out.data).toMatchObject({
        skipped: 1,
        skippedObjects: [{ object: 'Car__c', reason: 'describe-unavailable' }]
      });
      expect(fs.readFileSync(planFile('Car__c'), 'utf8')).toBe(before);
    });

    it('shared failure: skips later objects that run the same failing trigger and reports them', async () => {
      mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Boat__c')]);
      mockScan.mockResolvedValue({
        ...usage(['Car__c', 'Boat__c']),
        components: new Map([['cartrigger', new Set(['Car__c', 'Boat__c'])]])
      });
      let skip: ReadonlyMap<string, string> | undefined;
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        skip = options.skip;
        const failed: SeedWriteResult = {
          object: 'Car__c',
          inserted: 0,
          updated: 0,
          failed: 6,
          ids: [],
          records: [],
          failures: [
            {
              index: 0,
              op: 'insert',
              code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
              message: 'Apex trigger CarTrigger caused an unexpected exception'
            }
          ]
        };
        options.onObjectFailed?.(failed, ['Boat__c']);
        return [failed];
      });
      const out = await run();
      expect(skip?.get('Boat__c')).toBe('shared-failure with trigger CarTrigger');
      expect(out.success).toBe(true);
      expect(out.data).toMatchObject({
        outcome: 'failed',
        failed: 6,
        failedObjects: 1,
        skipped: 1,
        skippedObjects: [{ object: 'Boat__c', reason: 'shared-failure with trigger CarTrigger' }]
      });
    });

    it('shared failure with an unknown component skips nothing', async () => {
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        const failed: SeedWriteResult = {
          object: 'Car__c',
          inserted: 0,
          updated: 0,
          failed: 1,
          ids: [],
          records: [],
          failures: [{ index: 0, op: 'insert', message: 'Apex trigger Mystery caused an unexpected exception' }]
        };
        options.onObjectFailed?.(failed, ['Boat__c']);
        return [failed];
      });
      const out = await run();
      expect(out.data).toMatchObject({ skipped: 0 });
    });

    it('reports seeded, failedObjects and skipped object counts', async () => {
      mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Boat__c')]);
      mockWrite.mockResolvedValue([
        result('Car__c', ['a']),
        { object: 'Boat__c', inserted: 1, updated: 0, failed: 2, ids: ['b'], records: [], failures: [] }
      ]);
      const out = await run();
      expect(out.data).toMatchObject({ outcome: 'partial', seeded: 1, failedObjects: 1, skipped: 0 });
    });

    it('reports every skipped object, with no cap', async () => {
      mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, _t, options) => {
        for (let i = 0; i < 25; i++) options?.onDescribeUnavailable?.(`Skip${i}__c`);
        return [seedObject('Car__c')];
      });
      const out = await run();
      const data = out.data as { skipped: number; skippedObjects: unknown[] };
      expect(data.skipped).toBe(25);
      expect(data.skippedObjects).toHaveLength(25);
    });

    describe('per-object org check', () => {
      const names = ['A__c', 'B__c', 'C__c', 'D__c'];
      const rowsOf = (name: string) => mockWrite.mock.calls[0][3].get(name);

      it('mixed plans: each object is decided on its own plan orgId', async () => {
        mockBuild.mockResolvedValue(names.map(seedObject));
        storePlan('A__c'); // live org, same fingerprint: case 1
        storePlan('B__c', { orgId: OLD_ORG, fingerprint: 'stale' }); // old org, other fingerprint: 4b
        storePlan('C__c', { orgId: undefined }); // no orgId: case 5 (another org)
        // D__c: no plan: case 3
        const beforeA = fs.readFileSync(planFile('A__c'), 'utf8');
        const out = await run();
        expect(mockWrite).toHaveBeenCalledTimes(1);
        expect(rowsOf('A__c')).toBeUndefined();
        expect(rowsOf('B__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `g${i}` })));
        expect(rowsOf('C__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `saved${i}`, Parent__c: 'OLDP' })));
        expect(rowsOf('D__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `g${i}` })));
        const opts = mockWrite.mock.calls[0][4];
        expect(opts.knownIds?.get('A__c')).toHaveLength(6);
        expect(opts.updateIds?.size).toBe(0);
        expect(fs.readFileSync(planFile('A__c'), 'utf8')).toBe(beforeA);
        for (const n of ['B__c', 'C__c', 'D__c']) {
          expect(readPlan(n).orgId).toBe('00Dxx0000000001AAA');
          expect(readPlan(n).records[0].id).toBe(newId(n, 0));
        }
        expect(readPlan('B__c').fingerprint).toBe(fpOf('B__c'));
        expect(out.data).toMatchObject({ outcome: 'succeeded', seeded: 3, skipped: 0 });
      });

      it('the whole run is skipped only when every object is case 1 with 6 rows', async () => {
        mockBuild.mockResolvedValue([seedObject('A__c'), seedObject('B__c')]);
        storePlan('A__c');
        storePlan('B__c');
        expect((await run()).data).toMatchObject({ outcome: 'skipped' });
        expect(mockWrite).not.toHaveBeenCalled();
        storePlan('B__c', {}, 5);
        await run();
        expect(mockWrite).toHaveBeenCalledTimes(1);
        expect(rowsOf('A__c')).toBeUndefined();
        expect(rowsOf('B__c')).toHaveLength(1);
      });

      it('one old-org plan stops the whole-run skip even when the others are current', async () => {
        mockBuild.mockResolvedValue([seedObject('A__c'), seedObject('B__c')]);
        storePlan('A__c');
        storePlan('B__c', { orgId: OLD_ORG });
        await run();
        expect(mockWrite).toHaveBeenCalledTimes(1);
        expect(rowsOf('A__c')).toBeUndefined();
        expect(rowsOf('B__c')).toHaveLength(6);
      });

      it('objects skipped in an earlier run are evaluated again, and counted only if skipped again', async () => {
        storePlan('Car__c', { orgId: OLD_ORG });
        mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, _t, options) => {
          options?.onDescribeUnavailable?.('Car__c');
          return [seedObject('Boat__c')];
        });
        const step = new SeedDataStep();
        const first = await step.execute(createContext());
        expect(first.data).toMatchObject({ skipped: 1 });
        expect(readPlan('Car__c').orgId).toBe(OLD_ORG);

        // Next run: describe works. Car__c is decided from its plan (old org: not current).
        mockWrite.mockClear();
        mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Boat__c')]);
        const second = await step.execute(createContext());
        expect(second.data).toMatchObject({ skipped: 0, skippedObjects: [] });
        expect(rowsOf('Car__c')).toHaveLength(6);
        expect(readPlan('Car__c').orgId).toBe('00Dxx0000000001AAA');

        // Third run: skipped again, counted again.
        mockWrite.mockClear();
        mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, _t, options) => {
          options?.onDescribeUnavailable?.('Car__c');
          return [seedObject('Boat__c')];
        });
        const third = await step.execute(createContext());
        expect(third.data).toMatchObject({ skipped: 1, skippedObjects: [{ object: 'Car__c' }] });
      });

      it('shared-failure skips are not remembered for the next run', async () => {
        mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Boat__c')]);
        mockScan.mockResolvedValue({
          ...usage(['Car__c', 'Boat__c']),
          components: new Map([['cartrigger', new Set(['Car__c', 'Boat__c'])]])
        });
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const failed: SeedWriteResult = {
            object: 'Car__c',
            inserted: 0,
            updated: 0,
            failed: 6,
            ids: [],
            records: [],
            failures: [
              {
                index: 0,
                op: 'insert',
                code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
                message: 'Apex trigger CarTrigger caused an unexpected exception'
              }
            ]
          };
          options.onObjectFailed?.(failed, ['Boat__c']);
          return [failed];
        });
        const step = new SeedDataStep();
        expect((await step.execute(createContext())).data).toMatchObject({ skipped: 1 });
        mockWrite.mockClear();
        echoWrite();
        const next = await step.execute(createContext());
        expect(next.data).toMatchObject({ skipped: 0, skippedObjects: [] });
        expect(rowsOf('Boat__c')).toHaveLength(6);
        expect(rowsOf('Car__c')).toHaveLength(6);
      });
    });
  });
});
