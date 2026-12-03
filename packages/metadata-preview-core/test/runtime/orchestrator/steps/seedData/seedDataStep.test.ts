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
    truncated: false,
    validationRules: new Map(),
    flowLabels: new Map(),
    components: new Map()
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
      connection: {
        query,
        getUsername: () => `${record(rec).orgId}!preview`,
        getAuthInfoFields: () => ({ orgId: record(rec).orgId })
      } as unknown as Connection,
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

    it("seeds when the connection is the record's preview org", async () => {
      const result = await new SeedDataStep().execute(createContext());
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
    });

    it.each(['preview@example.com', '00Dxx0000000002AAA!preview'])(
      "refuses to seed when the connection username is %s, not the record's preview id",
      async username => {
        const connection = { query, getUsername: () => username } as unknown as Connection;
        const result = await new SeedDataStep().execute(createContext({ connection }));
        expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
        expect(mockScan).not.toHaveBeenCalled();
        expect(mockWrite).not.toHaveBeenCalled();
      }
    );

    it('seeds when the connection org id is the record org and not the source org', async () => {
      const result = await new SeedDataStep().execute(createContext({}, { sourceOrgId: '00Dxx0000000009AAA' }));
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
    });

    it("refuses to seed when the connection org id is not the record's org id", async () => {
      const connection = {
        query,
        getUsername: () => '00Dxx0000000001AAA!preview',
        getAuthInfoFields: () => ({ orgId: '00Dxx0000000009AAA' })
      } as unknown as Connection;
      const result = await new SeedDataStep().execute(createContext({ connection }));
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
      expect(mockScan).not.toHaveBeenCalled();
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it('refuses to seed when the connection org id is the source org id', async () => {
      const result = await new SeedDataStep().execute(
        createContext({}, { orgId: '00Dxx0000000001AAA', sourceOrgId: '00Dxx0000000001AAA' })
      );
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
      expect(mockScan).not.toHaveBeenCalled();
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

    it('leaves only the pending marker (its fingerprint, no records) when nothing was inserted', async () => {
      mockWrite.mockResolvedValue([
        { object: 'Car__c', inserted: 0, updated: 0, failed: 6, ids: [], records: [], failures: [] }
      ]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      const plan = JSON.parse(fs.readFileSync(path.join(root, '.seed-plan', 'car__c.json'), 'utf8'));
      expect(plan.records).toEqual([]);
      expect(plan.fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(plan.inProgress).toBe(true);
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
      // Another org, so the plan of the first run is not a plain skip (case 2).
      const second = await step.execute(createContext({}, { orgId: '00Dxx0000000002AAA' }));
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

    // Every object on a required cycle is dropped. Dropped is skipped, never failed.
    it('reports an object dropped for a lookup cycle as skipped with a reason, not failed', async () => {
      mockGenerate.mockImplementation(() => new Map());
      mockBuild.mockResolvedValue(cyclePair());
      mockWrite.mockResolvedValue([]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({
        outcome: 'skipped',
        inserted: 0,
        failed: 0,
        skipped: 2,
        skippedObjects: [
          { object: 'A', reason: 'dropped: dependency cycle' },
          { object: 'B', reason: 'dropped: dependency cycle' }
        ]
      });
      expect(fs.existsSync(path.join(root, '.seed-plan', 'a.json'))).toBe(false);
      expect(fs.existsSync(path.join(root, '.seed-plan', 'b.json'))).toBe(false);
    });

    it('stays succeeded when only the cyclic objects are dropped', async () => {
      mockBuild.mockResolvedValue([...cyclePair(), seedObject('Car__c')]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'succeeded', inserted: 1, failed: 0, skipped: 2 });
    });

    it('says already seeded when every other object is done and one is dropped for a cycle', async () => {
      mockBuild.mockResolvedValue([...cyclePair(), seedObject('Car__c')]);
      const fp = computeSeedFingerprint(seedObject('Car__c'), { locale: 'en_US' });
      fs.mkdirSync(path.join(root, '.seed-plan'), { recursive: true });
      fs.writeFileSync(
        path.join(root, '.seed-plan', 'car__c.json'),
        JSON.stringify({
          [SEED_PLAN_TAG]: true,
          version: 1,
          object: 'Car__c',
          orgId: '00Dxx0000000001AAA',
          fingerprint: fp,
          records: Array.from({ length: 6 }, (_, i) => ({ id: `001xx000000old${i}`, values: { Name: `s${i}` } }))
        })
      );
      const result = await new SeedDataStep().execute(createContext());
      expect(result.message).toBe('Already seeded');
      expect(result.data).toMatchObject({
        outcome: 'skipped',
        failed: 0,
        skippedObjects: [
          { object: 'A', reason: 'dropped: dependency cycle' },
          { object: 'B', reason: 'dropped: dependency cycle' }
        ]
      });
      expect(mockWrite).not.toHaveBeenCalled();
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
      // Shortfall 2 for Car__c only: dropped A and B add no failures and no shortfall.
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 1, failed: 2 });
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
        // Nothing was written after the abort but the pending marker from before the insert.
        const plan = JSON.parse(fs.readFileSync(path.join(root, '.seed-plan', 'car__c.json'), 'utf8'));
        expect(plan).toMatchObject({ records: [] });
        expect(plan.fingerprint).toMatch(/^[0-9a-f]{16}$/);
        expect(plan.inProgress).toBe(true);
        expect(mockWrite).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps the 5 minute timeout when config.timeout is undefined', () => {
      const step = new SeedDataStep({ timeout: undefined });
      expect((step as unknown as { config: { timeout: number } }).config.timeout).toBe(5 * 60 * 1000);
    });

    describe('timeout after rows were inserted', () => {
      const hangAfterTwoRows = () =>
        mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
          await options.onObjectWritten?.({
            object: 'Car__c',
            inserted: 2,
            updated: 0,
            failed: 0,
            failures: [],
            ids: ['a01', 'a02'],
            records: [
              { id: 'a01', values: { Name: 'one' } },
              { id: 'a02', values: { Name: 'two' } }
            ]
          });
          return new Promise(() => undefined);
        });

      it('reports rows inserted before the timeout', async () => {
        jest.useFakeTimers();
        try {
          hangAfterTwoRows();
          const pending = new SeedDataStep().execute(createContext());
          await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 10);
          const result = await pending;
          expect(result.data).toMatchObject({ outcome: 'failed', inserted: 2, succeeded: 2 });
          expect(result.message).toContain('Seeding stopped early: 2 record(s) inserted');
        } finally {
          jest.useRealTimers();
        }
      });

      it('writes the plan for an object inserted before the timeout', async () => {
        jest.useFakeTimers();
        try {
          hangAfterTwoRows();
          const pending = new SeedDataStep().execute(createContext());
          await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 10);
          await pending;
          // The plan write started before the timeout is real file IO, which fake timers do not advance:
          // give it real time to finish, then read.
          jest.useRealTimers();
          const file = path.join(root, '.seed-plan', 'Car__c.json');
          for (let i = 0; i < 100 && !fs.readFileSync(file, 'utf8').includes('a02'); i++)
            await new Promise(resolve => setTimeout(resolve, 20));
          const plan = fs.readFileSync(file, 'utf8');
          expect(plan).toContain('a01');
          expect(plan).toContain('a02');
        } finally {
          jest.useRealTimers();
        }
      });

      it('keeps tallies separate for two runs on one step instance', async () => {
        jest.useFakeTimers();
        try {
          hangAfterTwoRows();
          const step = new SeedDataStep();
          const first = step.execute(createContext());
          await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 10);
          expect((await first).data).toMatchObject({ inserted: 2 });
          // Second run: the writer inserts nothing and hangs.
          mockWrite.mockImplementation(() => new Promise(() => undefined));
          const second = step.execute(createContext());
          await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 10);
          expect((await second).data).toMatchObject({ outcome: 'failed', inserted: 0, succeeded: 0 });
        } finally {
          jest.useRealTimers();
        }
      });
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
    const context = createContext({
      connection: {
        query,
        describe,
        getUsername: () => '00Dxx0000000001AAA!preview',
        getAuthInfoFields: () => ({ orgId: '00Dxx0000000001AAA' })
      } as unknown as Connection
    });
    const result = await new SeedDataStep().execute(context);
    expect(result.data).toMatchObject({ outcome: 'failed' });
    expect(result.message).toBe('Describe failed for every object: down');
    expect(result.message).not.toContain('No seedable objects');
    expect(JSON.stringify((context.logger.warn as jest.Mock).mock.calls)).toContain('Describe failed for every object');
  });

  it('reports failed, with the failure and the skip reasons, when some describes fail and none yields an object', async () => {
    mockScan.mockResolvedValue(usage(['Ok__c', 'Bad__c'], [], [{ name: 'Odd__c', reason: 'no fields' }]));
    mockBuild.mockImplementation(async (conn, _u, _m, _l, _s, _t, options) => {
      const connection = conn as unknown as Connection;
      await connection.describe('Ok__c');
      options?.onDescribeUnavailable?.('Ok__c', 'not seedable');
      await connection.describe('Bad__c').catch(() => undefined);
      options?.onDescribeUnavailable?.('Bad__c', 'down');
      return [];
    });
    const describe = jest.fn(async (name: string) => {
      if (name === 'Bad__c') throw new Error('down');
      return {};
    });
    const context = createContext({
      connection: {
        query,
        describe,
        getUsername: () => '00Dxx0000000001AAA!preview',
        getAuthInfoFields: () => ({ orgId: '00Dxx0000000001AAA' })
      } as unknown as Connection
    });
    const result = await new SeedDataStep().execute(context);
    expect(result.data).toMatchObject({ outcome: 'failed', inserted: 0, skipped: 2 });
    expect(result.data).toMatchObject({
      skippedObjects: [
        { object: 'Ok__c', reason: 'describe-unavailable: not seedable' },
        { object: 'Bad__c', reason: 'describe-unavailable: down' }
      ]
    });
    expect(result.message).toContain('down');
    expect(result.message).not.toContain('No seedable objects');
    expect(result.detail).toEqual(['Not seeding Odd__c: no fields']);
    expect(JSON.stringify((context.logger.warn as jest.Mock).mock.calls)).toContain('down');
  });

  it('keeps the skip reasons when nothing is seedable and no describe failed', async () => {
    mockScan.mockResolvedValue(usage(['Car__c'], [], [{ name: 'Odd__c', reason: 'no fields' }]));
    mockBuild.mockResolvedValue([]);
    const result = await new SeedDataStep().execute(createContext());
    expect(result.data).toMatchObject({ outcome: 'skipped' });
    expect(result.detail).toEqual(['Not seeding Odd__c: no fields']);
  });

  it('reports no seedable objects as skipped when not every describe failed', async () => {
    mockBuild.mockResolvedValue([]);
    const result = await new SeedDataStep().execute(createContext());
    expect(result.data).toMatchObject({ outcome: 'skipped' });
    expect(result.message).toBe('No seedable objects');
  });

  it('reports partial, not succeeded, when every write worked but an object was skipped for an error', async () => {
    mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, _t, options) => {
      options?.onDescribeUnavailable?.('Gone__c');
      return [seedObject('Car__c')];
    });
    mockWrite.mockResolvedValue([written('Car__c', 'a')]);
    const result = await new SeedDataStep().execute(createContext());
    expect(result.data).toMatchObject({ outcome: 'partial', failed: 0, skipped: 1 });
  });

  it('logs why the project root lookup failed and still seeds without plan files', async () => {
    mockBuild.mockResolvedValue([seedObject('Car__c')]);
    mockWrite.mockResolvedValue([written('Car__c', 'a')]);
    const context = createContext({
      projectFiles: createNodeProjectFiles({
        getSourcePaths: jest.fn(async () => ({ fsPaths: [path.join(root, 'force-app')] })),
        getProjectRoot: async () => {
          throw new Error('no workspace folder');
        }
      })
    });
    const result = await new SeedDataStep().execute(context);
    const logged = JSON.stringify((context.logger.warn as jest.Mock).mock.calls);
    expect(logged).toContain('no workspace folder');
    expect(logged).toContain('The host gave no project root');
    expect(result.data).toMatchObject({ outcome: 'succeeded' });
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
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

  describe('plan first, insert second', () => {
    const planPath = () => path.join(root, '.seed-plan', 'car__c.json');
    const readPlanFile = () => JSON.parse(fs.readFileSync(planPath(), 'utf8'));
    const failingFinalWrites = (failures: number) => {
      const base = createNodeProjectFiles();
      const attempts: string[] = [];
      const projectFiles = createNodeProjectFiles({
        getSourcePaths: jest.fn(async () => ({ fsPaths: [path.join(root, 'force-app')] })),
        getProjectRoot: async () => root,
        writeFile: async (file, content, options) => {
          if (content.includes('"fingerprint"') && !content.includes('"inProgress"')) {
            attempts.push(file);
            if (attempts.length <= failures) throw new Error('disk full');
          }
          return base.writeFile!(file, content, options);
        }
      });
      return { projectFiles, attempts };
    };

    it('writes a pending plan (with the fingerprint) before the insert and clears inProgress after it', async () => {
      let before: Record<string, unknown> | undefined;
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        before = readPlanFile();
        const r = written('Car__c', 'a01xx0000000001AAA');
        await options.onObjectWritten?.(r);
        return [r];
      });
      const result = await new SeedDataStep().execute(createContext());
      expect(before).toMatchObject({ orgId: '00Dxx0000000001AAA', records: [] });
      expect(before?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(before?.inProgress).toBe(true);
      expect(readPlanFile()).not.toHaveProperty('inProgress');
      expect(readPlanFile().fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(readPlanFile().records).toHaveLength(1);
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
    });

    it('skips the object and inserts nothing when the pending plan cannot be written', async () => {
      fs.mkdirSync(path.join(root, '.seed-plan'));
      fs.writeFileSync(planPath(), '{"mine":true}');
      mockWrite.mockResolvedValue([]);
      const result = await new SeedDataStep().execute(createContext());
      expect(mockWrite.mock.calls[0][4].skip?.get('Car__c')).toBe('plan-not-writable');
      expect(result.data).toMatchObject({
        outcome: 'skipped',
        inserted: 0,
        skipped: 1,
        skippedObjects: [{ object: 'Car__c', reason: 'plan-not-writable' }]
      });
      expect(fs.readFileSync(planPath(), 'utf8')).toBe('{"mine":true}');
    });

    it('retries a failed final plan write once and stays succeeded when the retry works', async () => {
      const { projectFiles, attempts } = failingFinalWrites(1);
      const result = await new SeedDataStep().execute(createContext({ projectFiles }));
      expect(attempts).toHaveLength(2);
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
      expect(result.data).not.toHaveProperty('planWriteFailed');
      expect(readPlanFile().fingerprint).toMatch(/^[0-9a-f]{16}$/);
    });

    it('retries a failed final plan write once, then reports planWriteFailed and partial', async () => {
      const { projectFiles, attempts } = failingFinalWrites(99);
      const context = createContext({ projectFiles });
      const result = await new SeedDataStep().execute(context);
      expect(attempts).toHaveLength(2);
      expect(result.data).toMatchObject({ outcome: 'partial', inserted: 1, planWriteFailed: ['Car__c'] });
      // Only the pending marker is left: inProgress, no records.
      expect(readPlanFile().records).toEqual([]);
      expect(readPlanFile().inProgress).toBe(true);
      expect(JSON.stringify((context.logger.warn as jest.Mock).mock.calls)).toContain('may add duplicates');
    });

    it('keeps the records and inProgress when a row failed', async () => {
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        const r = { ...written('Car__c', 'a01xx0000000001AAA'), failed: 1 };
        await options.onObjectWritten?.(r);
        return [r];
      });
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'partial' });
      expect(readPlanFile().records).toHaveLength(1);
      expect(readPlanFile().inProgress).toBe(true);
    });

    it('keeps inProgress when the run was aborted after the rows went in', async () => {
      const controller = new AbortController();
      mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
        const r = written('Car__c', 'a01xx0000000001AAA');
        controller.abort();
        await options.onObjectWritten?.(r);
        return [r];
      });
      await new SeedDataStep().execute(createContext({ signal: controller.signal }));
      expect(readPlanFile().records).toHaveLength(1);
      expect(readPlanFile().inProgress).toBe(true);
    });

    it('says in the message that plan files were not written when there is no project root', async () => {
      const lonely = fs.mkdtempSync(path.join(tmpdir(), 'seed-step-lonely-'));
      try {
        const context = createContext({
          projectFiles: createNodeProjectFiles({ getSourcePaths: jest.fn(async () => ({ fsPaths: [lonely] })) })
        } as Partial<SetupContext>);
        const result = await new SeedDataStep().execute(context);
        expect(result.message).toContain('plan files were not written, so the rows may be duplicated next run');
        expect(result.data).toMatchObject({ outcome: 'succeeded', skipped: 0 });
      } finally {
        fs.rmSync(lonely, { recursive: true, force: true });
      }
    });

    it('adds the error to the reason when a describe is unavailable', async () => {
      mockBuild.mockImplementation(async (_c, _u, _m, _l, _s, _t, options) => {
        options?.onDescribeUnavailable?.('Gone__c', 'boom');
        return [seedObject('Car__c')];
      });
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({
        skippedObjects: [{ object: 'Gone__c', reason: 'describe-unavailable: boom' }]
      });
    });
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
            values: { Name: `saved${i}`, Gone__c: 'OLDP' }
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

    it('case 1 never tops up: a completed plan with 4 rows is trusted and skipped', async () => {
      storePlan('Car__c', {}, 4);
      const before = fs.readFileSync(planFile('Car__c'), 'utf8');
      const result = await run();
      expect(mockWrite).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({ outcome: 'skipped' });
      expect(fs.readFileSync(planFile('Car__c'), 'utf8')).toBe(before);
    });

    it('a completed plan without records is generated like case 3, not trusted', async () => {
      storePlan('Car__c', {}, 0);
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(readPlan('Car__c').records).toHaveLength(6);
    });

    it('case 2: other org, same fingerprint inserts the saved values (minus fields the schema lacks) and writes new ids and orgId', async () => {
      storePlan('Car__c', { orgId: OLD_ORG });
      await run();
      expect(rowsFor('Car__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `saved${i}` })));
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

    describe('case 4 with a partial failure', () => {
      // 4 stored rows. The run updates oldId 0-2, inserts 2 new rows, and oldId 3 fails.
      const partialWrite = () =>
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const r: SeedWriteResult = {
            object: 'Car__c',
            inserted: 2,
            updated: 3,
            failed: 1,
            ids: [0, 1, 2].map(oldId).concat([newId('Car__c', 0), newId('Car__c', 1)]),
            records: [0, 1, 2]
              .map(oldId)
              .concat([newId('Car__c', 0), newId('Car__c', 1)])
              .map(id => ({ id, values: { Name: `new-${id}` } })),
            failures: [{ index: 3, op: 'update', message: 'boom' }]
          };
          await options.onObjectWritten?.(r);
          return [r];
        });

      it('keeps the old fingerprint and every record, then a second run retries the failed row and advances', async () => {
        storePlan('Car__c', { fingerprint: 'stale' }, 4);
        partialWrite();
        const first = await run();
        expect(first.data).toMatchObject({ outcome: 'partial', failed: 1 });
        const afterFirst = readPlan('Car__c');
        expect(afterFirst.fingerprint).toBe('stale');
        const ids = afterFirst.records.map((r: { id: string }) => r.id);
        expect(ids).toEqual([0, 1, 2].map(oldId).concat([newId('Car__c', 0), newId('Car__c', 1), oldId(3)]));
        expect(afterFirst.records.at(-1).values.Name).toBe('saved3');

        await run();
        // Same org, old fingerprint: case 4 again, and the failed id is sent as an update.
        expect(mockWrite.mock.calls[1][4].updateIds?.get('Car__c')).toContain(oldId(3));
        expect(readPlan('Car__c').fingerprint).toBe(fpOf('Car__c'));
      });

      it('does not let the stale old-schema rows come back as case 2 in another org', async () => {
        storePlan('Car__c', { fingerprint: 'stale' }, 4);
        partialWrite();
        await run();
        await new SeedDataStep().execute(createContext({}, { orgId: '00Dxx0000000003AAA' }));
        const rows = mockWrite.mock.calls[1][3].get('Car__c');
        expect(rows).toHaveLength(6);
        expect(rows?.every(r => String(r.Name).startsWith('g'))).toBe(true);
        expect(mockWrite.mock.calls[1][4].updateIds?.size).toBe(0);
      });
    });

    it('case 4b: other org and new fingerprint inserts everything, no updates', async () => {
      storePlan('Car__c', { fingerprint: 'stale', orgId: OLD_ORG });
      await run();
      expect(rowsFor('Car__c')).toHaveLength(6);
      expect(mockWrite.mock.calls[0][4].updateIds?.size).toBe(0);
    });

    it('case 5: a plan without orgId is ignored like a corrupted one: fresh rows, plan replaced', async () => {
      storePlan('Car__c', { orgId: undefined });
      await run();
      expect(rowsFor('Car__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `g${i}` })));
      expect(mockWrite.mock.calls[0][4].updateIds?.size).toBe(0);
      expect(readPlan('Car__c').orgId).toBe('00Dxx0000000001AAA');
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

    describe('case 4 with more than 6 stored rows', () => {
      it('updates every stored row by id and generates one row for each', async () => {
        storePlan('Car__c', { fingerprint: 'stale' }, 8);
        await run();
        expect(mockWrite.mock.calls[0][4].updateIds?.get('Car__c')).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(oldId));
        expect(rowsFor('Car__c')).toHaveLength(8);
      });

      it('keeps the old fingerprint and the old row when a row beyond the sixth fails', async () => {
        storePlan('Car__c', { fingerprint: 'stale' }, 8);
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const ids = [0, 1, 2, 3, 4, 5, 6].map(oldId);
          const r: SeedWriteResult = {
            object: 'Car__c',
            inserted: 0,
            updated: 7,
            failed: 1,
            ids,
            records: ids.map(id => ({ id, values: { Name: `new-${id}` } })),
            failures: [{ index: 7, op: 'update', id: oldId(7), message: 'boom' }]
          };
          await options.onObjectWritten?.(r);
          return [r];
        });
        const result = await run();
        expect(result.data).toMatchObject({ outcome: 'partial', failed: 1 });
        const after = readPlan('Car__c');
        expect(after.fingerprint).toBe('stale');
        expect(after.records.map((r: { id: string }) => r.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(oldId));
        expect(after.records[7].values.Name).toBe('saved7');
        expect(after.records[0].values.Name).toBe(`new-${oldId(0)}`);
      });

      it('advances the fingerprint when all rows, also beyond the sixth, were updated', async () => {
        storePlan('Car__c', { fingerprint: 'stale' }, 8);
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const ids = [0, 1, 2, 3, 4, 5, 6, 7].map(oldId);
          const r: SeedWriteResult = {
            object: 'Car__c',
            inserted: 0,
            updated: 8,
            failed: 0,
            ids,
            records: ids.map(id => ({ id, values: { Name: `new-${id}` } })),
            failures: []
          };
          await options.onObjectWritten?.(r);
          return [r];
        });
        await run();
        const after = readPlan('Car__c');
        expect(after.fingerprint).toBe(fpOf('Car__c'));
        expect(after.records).toHaveLength(8);
        expect(after.records.every((r: { values: { Name: string } }) => r.values.Name.startsWith('new-'))).toBe(true);
      });
    });

    describe('deferred lookups on kept rows', () => {
      const SELF = { field: 'Self__c', target: 'Car__c' };
      const selfObject = (): SeedObject => ({
        ...seedObject('Car__c'),
        references: [{ field: 'Self__c', target: 'Car__c', required: false }]
      });
      // A writer that writes nothing new and only reports how the second pass went.
      const linkOnly = (pendingLinks: Array<{ field: string; target: string }>) =>
        mockWrite.mockImplementationOnce(async () => [
          {
            object: 'Car__c',
            inserted: 0,
            updated: 0,
            failed: 0,
            ids: [],
            records: [],
            failures: [],
            linked: 5,
            pendingLinks
          }
        ]);
      const selfFp = () => computeSeedFingerprint(selfObject(), { locale: 'en_US' });
      const store = (extra: Record<string, unknown> = {}, n = 6) =>
        storePlan('Car__c', { fingerprint: selfFp(), ...extra }, n);
      beforeEach(() => mockBuild.mockResolvedValue([selfObject()]));

      it('does not skip a full case 1 object that still has a pending link, and clears it once linked', async () => {
        store({ deferredReferences: [SELF] });
        linkOnly([]);
        const result = await run();
        expect(mockWrite).toHaveBeenCalledTimes(1);
        expect(mockWrite.mock.calls[0][4].relink).toEqual(new Set(['Car__c']));
        expect(rowsFor('Car__c')).toBeUndefined();
        expect(result.message).toContain('5 link update(s) applied');
        const after = readPlan('Car__c');
        expect(after.deferredReferences).toBeUndefined();
        expect(after.fingerprint).toBe(selfFp());
        expect(after.records).toHaveLength(6);
      });

      it('keeps a link that failed in the plan, so the next run tries it again', async () => {
        store({ deferredReferences: [SELF] });
        linkOnly([SELF]);
        await run();
        expect(readPlan('Car__c').deferredReferences).toEqual([SELF]);
        linkOnly([]);
        await run();
        expect(mockWrite).toHaveBeenCalledTimes(2);
        expect(mockWrite.mock.calls[1][4].relink).toEqual(new Set(['Car__c']));
        expect(readPlan('Car__c').deferredReferences).toBeUndefined();
      });

      it('still skips a full case 1 object whose plan has no deferredReferences (an older file)', async () => {
        store();
        const result = await run();
        expect(mockWrite).not.toHaveBeenCalled();
        expect(result.data).toMatchObject({ outcome: 'skipped' });
      });

      it('lists every deferred lookup as pending when a resume top-up is written, then clears it after linking', async () => {
        store({ inProgress: true }, 4);
        let atWrite: unknown;
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const r: SeedWriteResult = {
            ...result('Car__c', [newId('Car__c', 0), newId('Car__c', 1)]),
            pendingLinks: []
          };
          await options.onObjectWritten?.(r);
          atWrite = readPlan('Car__c').deferredReferences;
          return [r];
        });
        await run();
        expect(atWrite).toEqual([SELF]);
        expect(readPlan('Car__c').deferredReferences).toBeUndefined();
        expect(readPlan('Car__c').records).toHaveLength(6);
      });

      it('leaves the plan pending when the run stops before the second pass', async () => {
        store({ inProgress: true }, 4);
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const r = result('Car__c', [newId('Car__c', 0), newId('Car__c', 1)]);
          await options.onObjectWritten?.(r);
          return [r];
        });
        await run();
        expect(readPlan('Car__c').deferredReferences).toEqual([SELF]);
      });

      it('links the kept rows of a resumed plan and finishes it', async () => {
        store({ inProgress: true, deferredReferences: [SELF] });
        linkOnly([]);
        await run();
        expect(mockWrite.mock.calls[0][4].relink).toEqual(new Set(['Car__c']));
        const after = readPlan('Car__c');
        expect(after.fingerprint).toBe(selfFp());
        expect(after).not.toHaveProperty('inProgress');
        expect(after.deferredReferences).toBeUndefined();
      });

      it('does not relink an object from another org', async () => {
        store({ orgId: OLD_ORG, deferredReferences: [SELF] });
        await run();
        expect(mockWrite.mock.calls[0][4].relink).toEqual(new Set());
      });
    });

    describe('resuming a plan left inProgress', () => {
      const unfinished = { inProgress: true };
      const partialInsert = (ok: number) =>
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const r = {
            ...result(
              'Car__c',
              Array.from({ length: ok }, (_, i) => newId('Car__c', i))
            ),
            failed: 6 - ok
          };
          await options.onObjectWritten?.(r);
          return [r];
        });

      it('case 3 with failed rows leaves the plan inProgress, and the next run adds only the missing rows', async () => {
        partialInsert(4);
        const first = await run();
        expect(first.data).toMatchObject({ outcome: 'partial', inserted: 4, failed: 2 });
        const afterFirst = readPlan('Car__c');
        expect(afterFirst.inProgress).toBe(true);
        expect(afterFirst.fingerprint).toBe(fpOf('Car__c'));
        expect(afterFirst.records).toHaveLength(4);

        await run();
        const second = mockWrite.mock.calls[1];
        expect(second[3].get('Car__c')).toHaveLength(2);
        expect(second[4].knownIds?.get('Car__c')).toEqual([0, 1, 2, 3].map(i => newId('Car__c', i)));
        expect(second[4].updateIds?.size).toBe(0);
        const done = readPlan('Car__c');
        expect(done.records).toHaveLength(6);
        expect(done.records.slice(0, 4).map((r: { id: string }) => r.id)).toEqual(
          [0, 1, 2, 3].map(i => newId('Car__c', i))
        );
        expect(done.fingerprint).toBe(fpOf('Car__c'));
        expect(done).not.toHaveProperty('inProgress');
      });

      it('a plan left inProgress with records (as after a stop) is topped up, not regenerated', async () => {
        storePlan('Car__c', unfinished, 3);
        expect(readPlan('Car__c').inProgress).toBe(true);
        await run();
        expect(rowsFor('Car__c')).toHaveLength(3);
        expect(mockWrite.mock.calls[0][4].knownIds?.get('Car__c')).toEqual([0, 1, 2].map(oldId));
        expect(readPlan('Car__c').records).toHaveLength(6);
        expect(readPlan('Car__c').fingerprint).toBe(fpOf('Car__c'));
        expect(readPlan('Car__c')).not.toHaveProperty('inProgress');
      });

      it('does not resume after a schema change: a stale fingerprint on an inProgress plan takes case 4 (update by id)', async () => {
        storePlan('Car__c', { inProgress: true, fingerprint: 'stale' }, 3);
        await run();
        expect(rowsFor('Car__c')).toHaveLength(6);
        expect(mockWrite.mock.calls[0][4].knownIds?.get('Car__c')).toBeUndefined();
        expect(mockWrite.mock.calls[0][4].updateIds?.get('Car__c')).toEqual([0, 1, 2].map(oldId));
        const done = readPlan('Car__c');
        expect(done.fingerprint).toBe(fpOf('Car__c'));
        expect(done).not.toHaveProperty('inProgress');
      });

      it('ignores the records of an inProgress plan from another org (generates a full set, no saved values)', async () => {
        storePlan('Car__c', { ...unfinished, orgId: OLD_ORG }, 3);
        await run();
        const rows = rowsFor('Car__c');
        expect(rows).toHaveLength(6);
        expect(rows?.every(r => String(r.Name).startsWith('g'))).toBe(true);
        expect(mockWrite.mock.calls[0][4].knownIds?.get('Car__c')).toBeUndefined();
        expect(readPlan('Car__c').orgId).toBe('00Dxx0000000001AAA');
        expect(readPlan('Car__c').records).toHaveLength(6);
      });

      it('finishes an inProgress plan that already has every row without sending any', async () => {
        storePlan('Car__c', unfinished, 6);
        await run();
        expect(rowsFor('Car__c')).toBeUndefined();
        expect(readPlan('Car__c').fingerprint).toBe(fpOf('Car__c'));
        expect(readPlan('Car__c')).not.toHaveProperty('inProgress');
        expect(readPlan('Car__c').records).toHaveLength(6);
      });

      it('is never skipped as already seeded, and a complete plan without the flag still is', async () => {
        storePlan('Car__c', unfinished, 6);
        await run();
        expect(mockWrite).toHaveBeenCalledTimes(1);
        mockWrite.mockClear();
        const again = await run();
        expect(mockWrite).not.toHaveBeenCalled();
        expect(again.data).toMatchObject({ outcome: 'skipped' });
      });

      it('writes no pending marker over a plan that is already inProgress', async () => {
        storePlan('Car__c', unfinished, 3);
        let atWrite: unknown;
        mockWrite.mockImplementationOnce(async () => {
          atWrite = readPlan('Car__c');
          return [];
        });
        await run();
        expect((atWrite as { records: unknown[] }).records).toHaveLength(3);
      });

      it('a failed row on a resumed plan keeps it inProgress with the records that exist', async () => {
        storePlan('Car__c', unfinished, 3);
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const r = { ...result('Car__c', [newId('Car__c', 0), newId('Car__c', 1)]), failed: 1 };
          await options.onObjectWritten?.(r);
          return [r];
        });
        await run();
        const after = readPlan('Car__c');
        expect(after.inProgress).toBe(true);
        expect(after.fingerprint).toBe(fpOf('Car__c'));
        expect(after.records).toHaveLength(5);
      });

      it('case 4 is unchanged: a failed row keeps the old fingerprint and sets no flag', async () => {
        storePlan('Car__c', { fingerprint: 'stale' }, 3);
        mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
          const ids = [0, 1].map(oldId);
          const r: SeedWriteResult = {
            object: 'Car__c',
            inserted: 0,
            updated: 2,
            failed: 1,
            ids,
            records: ids.map(id => ({ id, values: { Name: 'n' } })),
            failures: [{ index: 2, op: 'update', id: oldId(2), message: 'boom' }]
          };
          await options.onObjectWritten?.(r);
          return [r];
        });
        await run();
        expect(readPlan('Car__c').fingerprint).toBe('stale');
        expect(readPlan('Car__c')).not.toHaveProperty('inProgress');
      });
    });

    it('case 4 replaces the id of a stored row whose record is gone with the fresh row id', async () => {
      storePlan('Car__c', { fingerprint: 'stale' }, 3);
      mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
        const ids = [oldId(0), oldId(1), newId('Car__c', 0)];
        const r: SeedWriteResult = {
          object: 'Car__c',
          inserted: 1,
          updated: 2,
          failed: 0,
          ids,
          records: ids.map(id => ({ id, values: { Name: 'n' } })),
          failures: [],
          replacedIds: [oldId(2)]
        };
        await options.onObjectWritten?.(r);
        return [r];
      });
      await run();
      const done = readPlan('Car__c');
      expect(done.records.map((r: { id: string }) => r.id)).toEqual([oldId(0), oldId(1), newId('Car__c', 0)]);
      expect(done.fingerprint).toBe(fpOf('Car__c'));
    });

    describe('per-object org check', () => {
      const names = ['A__c', 'B__c', 'C__c', 'D__c'];
      const rowsOf = (name: string) => mockWrite.mock.calls[0][3].get(name);

      it('mixed plans: each object is decided on its own plan orgId', async () => {
        mockBuild.mockResolvedValue(names.map(seedObject));
        storePlan('A__c'); // live org, same fingerprint: case 1
        storePlan('B__c', { orgId: OLD_ORG, fingerprint: 'stale' }); // old org, other fingerprint: 4b
        storePlan('C__c', { orgId: undefined }); // no orgId: ignored like a corrupted plan, so case 3
        // D__c: no plan: case 3
        const beforeA = fs.readFileSync(planFile('A__c'), 'utf8');
        const out = await run();
        expect(mockWrite).toHaveBeenCalledTimes(1);
        expect(rowsOf('A__c')).toBeUndefined();
        expect(rowsOf('B__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `g${i}` })));
        expect(rowsOf('C__c')).toEqual(Array.from({ length: 6 }, (_, i) => ({ Name: `g${i}` })));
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

      it('the whole run is skipped only when every object is a case 1 that is not a resume', async () => {
        mockBuild.mockResolvedValue([seedObject('A__c'), seedObject('B__c')]);
        storePlan('A__c');
        storePlan('B__c');
        expect((await run()).data).toMatchObject({ outcome: 'skipped' });
        expect(mockWrite).not.toHaveBeenCalled();
        storePlan('B__c', { inProgress: true }, 5);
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

  describe('project lock', () => {
    const lockFile = () => path.join(root, '.seed-plan', '.seed-lock.json');
    // A host with an exclusive create and a delete, so the step can lock.
    const lockingFiles = () => {
      const base = createNodeProjectFiles({
        getSourcePaths: jest.fn(async () => ({ fsPaths: [path.join(root, 'force-app')] })),
        getProjectRoot: async () => root
      });
      return {
        ...base,
        writeFile: async (p: string, c: string, o?: { exclusive?: boolean }) => {
          if (o?.exclusive && fs.existsSync(p)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
          return base.writeFile!(p, c);
        },
        deleteFile: async (p: string) => fs.rmSync(p, { force: true })
      };
    };
    const run = (overrides: Partial<SetupContext> = {}) =>
      new SeedDataStep().execute(createContext({ projectFiles: lockingFiles(), ...overrides }));
    const putLock = (startedAt: number | string) => {
      fs.mkdirSync(path.join(root, '.seed-plan'), { recursive: true });
      fs.writeFileSync(lockFile(), typeof startedAt === 'string' ? startedAt : JSON.stringify({ startedAt }));
    };

    it('holds the lock while seeding and releases it after a success', async () => {
      let during: boolean | undefined;
      mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
        during = fs.existsSync(lockFile());
        const r = written('Car__c', 'a01xx0000000001AAA');
        await options.onObjectWritten?.(r);
        return [r];
      });
      const result = await run();
      expect(during).toBe(true);
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
      expect(fs.existsSync(lockFile())).toBe(false);
      expect(fs.existsSync(path.join(root, '.seed-plan', 'car__c.json'))).toBe(true);
    });

    it('does not seed while a fresh lock is held, and leaves that lock alone', async () => {
      putLock(Date.now() - 1000);
      const before = fs.readFileSync(lockFile(), 'utf8');
      const result = await run();
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
      expect(result.message).toBe('Another preview is seeding this project');
      expect(mockWrite).not.toHaveBeenCalled();
      expect(fs.readFileSync(lockFile(), 'utf8')).toBe(before);
      expect(fs.existsSync(path.join(root, '.seed-plan', 'car__c.json'))).toBe(false);
    });

    it('skips, saying why, when the lock file stays unusable (not seeding unlocked)', async () => {
      const files = lockingFiles();
      const result = await run({
        projectFiles: {
          ...files,
          writeFile: async (p: string, c: string, o?: { exclusive?: boolean }) => {
            if (p === lockFile()) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
            return files.writeFile(p, c, o);
          }
        }
      });
      expect(result.data).toMatchObject({ outcome: 'skipped', inserted: 0 });
      expect(result.message).toContain('seed lock file cannot be used');
      expect(result.message).not.toContain('Another preview');
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it('takes over a stale lock (older than the 5 minute step timeout) and releases it', async () => {
      putLock(Date.now() - 5 * 60 * 1000 - 1000);
      const result = await run();
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(lockFile())).toBe(false);
    });

    it('takes over a lock it cannot read', async () => {
      putLock('not json');
      await run();
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(lockFile())).toBe(false);
    });

    it('releases the lock when the run throws', async () => {
      mockWrite.mockRejectedValueOnce(new Error('boom'));
      const result = await run();
      expect(result.data).toMatchObject({ outcome: 'failed' });
      expect(fs.existsSync(lockFile())).toBe(false);
    });

    it('releases the lock when the run is aborted', async () => {
      const controller = new AbortController();
      mockWrite.mockImplementationOnce(async () => {
        controller.abort();
        return [];
      });
      const result = await run({ signal: controller.signal });
      expect(result.data).toMatchObject({ outcome: 'failed' });
      expect(fs.existsSync(lockFile())).toBe(false);
    });

    it('releases the lock when nothing is left to seed', async () => {
      mockBuild.mockResolvedValue([]);
      await run();
      expect(fs.existsSync(lockFile())).toBe(false);
    });

    it('removes the plan of an object the project no longer uses after a run that seeded', async () => {
      const gone = path.join(root, '.seed-plan', 'gone__c.json');
      fs.mkdirSync(path.dirname(gone), { recursive: true });
      fs.writeFileSync(
        gone,
        JSON.stringify({
          [SEED_PLAN_TAG]: true,
          version: 1,
          object: 'Gone__c',
          orgId: '00Dxx0000000001AAA',
          records: []
        })
      );
      mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
        const r = written('Car__c', 'a01xx0000000001AAA');
        await options.onObjectWritten?.(r);
        return [r];
      });
      await run();
      expect(fs.existsSync(gone)).toBe(false);
      expect(fs.existsSync(path.join(root, '.seed-plan', 'car__c.json'))).toBe(true);
    });

    it('takes no lock when every object is already seeded', async () => {
      const files = lockingFiles();
      const writes: string[] = [];
      const spied = {
        ...files,
        writeFile: async (p: string, c: string, o?: { exclusive?: boolean }) => {
          writes.push(p);
          return files.writeFile(p, c, o);
        }
      };
      const fp = computeSeedFingerprint(seedObject('Car__c'), { locale: 'en_US' });
      fs.mkdirSync(path.join(root, '.seed-plan'), { recursive: true });
      fs.writeFileSync(
        path.join(root, '.seed-plan', 'car__c.json'),
        JSON.stringify({
          [SEED_PLAN_TAG]: true,
          version: 1,
          object: 'Car__c',
          orgId: '00Dxx0000000001AAA',
          fingerprint: fp,
          records: Array.from({ length: 6 }, (_, i) => ({ id: `001xx000000old${i}`, values: { Name: `s${i}` } }))
        })
      );
      const result = await run({ projectFiles: spied });
      expect(result.data).toMatchObject({ outcome: 'skipped' });
      expect(result.message).toBe('Already seeded');
      expect(writes).toEqual([]);
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it('seeds with no lock when the host cannot delete files (no exclusive write or deleteFile)', async () => {
      const result = await new SeedDataStep().execute(createContext());
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(lockFile())).toBe(false);
    });

    it('seeds with no lock when the project has no root', async () => {
      const files = lockingFiles();
      const result = await new SeedDataStep().execute(
        createContext({ projectFiles: { ...files, getProjectRoot: async () => undefined } })
      );
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(result.data).toMatchObject({ outcome: 'succeeded' });
      expect(fs.existsSync(lockFile())).toBe(false);
    });
  });
});
