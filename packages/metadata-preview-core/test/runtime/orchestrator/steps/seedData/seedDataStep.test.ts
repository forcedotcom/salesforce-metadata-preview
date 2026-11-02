import * as fs from 'node:fs';
import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Connection } from '@salesforce/core';
import { SetupContext } from '../../../../../src/runtime/orchestrator/contracts/setupContext';
import { generateSeedRecords } from '../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator';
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
  generateSeedRecords: jest.fn(() => new Map())
}));

describe('SeedDataStep', () => {
  const mockScan = scanProjectUsage as jest.MockedFunction<typeof scanProjectUsage>;
  const mockBuild = buildSeedObjects as jest.MockedFunction<typeof buildSeedObjects>;
  const mockWrite = writeSeedRecords as jest.MockedFunction<typeof writeSeedRecords>;
  const mockGenerate = generateSeedRecords as jest.MockedFunction<typeof generateSeedRecords>;

  let root: string;
  let query: jest.Mock;

  const usage = (customObjects: string[] = ['Car__c'], standardObjects: string[] = []) => ({
    customObjects,
    standardObjects,
    definedObjects: customObjects,
    fieldsInUse: new Map()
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
    failed: 0,
    ids: [id],
    records: [{ id, values: { Name: `${object} 1` } }]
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
        getSourcePaths: jest.fn(async () => ({ fsPaths: [path.join(root, 'force-app')] }))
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
    mockBuild.mockResolvedValue([seedObject('Car__c')]);
    mockWrite.mockImplementation(async (_c, _p, _o, _r, options: WriteOptions) => {
      const r = written('Car__c', 'a01xx0000000001AAA');
      options.onObjectWritten?.(r);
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

    it('skips when isSeedDone is true', () => {
      expect(new SeedDataStep().shouldExecute(createContext({}, { isSeedDone: true }))).toBe(false);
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
      expect(mockBuild).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 200, expect.anything());
      await new SeedDataStep().execute(
        createContext({ stepConfigs: { seedData: { maxObjects: 7 } } } as Partial<SetupContext>)
      );
      expect(mockBuild).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 7, expect.anything());
    });

    it('generates a fixed 6 records per object in en_US by default', async () => {
      mockBuild.mockResolvedValue([seedObject('Car__c'), seedObject('Account')]);
      await new SeedDataStep().execute(createContext());
      const counts = mockGenerate.mock.calls[0][1];
      expect([...counts.entries()]).toEqual([
        ['Car__c', 6],
        ['Account', 6]
      ]);
      expect(mockGenerate.mock.calls[0][3]).toEqual({ locale: 'en_US' });
    });

    it('uses the injected locale provider', async () => {
      const localeProvider = jest.fn(async () => 'de_DE');
      const context = createContext();
      await new SeedDataStep(undefined, { localeProvider }).execute(context);
      expect(localeProvider).toHaveBeenCalledWith(context);
      expect(mockGenerate.mock.calls[0][3]).toEqual({ locale: 'de_DE' });
    });

    it('passes the preview user id to the writer and reports counts', async () => {
      const result = await new SeedDataStep().execute(createContext());
      expect(mockWrite.mock.calls[0][4]).toMatchObject({ userId: '005xx0000000001AAA' });
      expect(result.success).toBe(true);
      expect(result.message).toBe('Seeded 1 record(s), 0 failed');
    });

    it('writes a seed-plan file for the inserted object under the project root', async () => {
      await new SeedDataStep().execute(createContext());
      const file = path.join(fs.realpathSync(root), 'seed-plan', 'Car__c.json');
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
        'preview-generated-seed-plan': true,
        orgId: '00Dxx0000000001AAA',
        object: 'Car__c',
        records: [{ id: 'a01xx0000000001AAA', Name: 'Car__c 1' }]
      });
    });

    it('writes no plan file when nothing was inserted', async () => {
      mockWrite.mockResolvedValue([{ object: 'Car__c', inserted: 0, failed: 6, ids: [], records: [] }]);
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(root, 'seed-plan'))).toBe(false);
    });

    it('does not overwrite a user-owned seed-plan file and still succeeds', async () => {
      fs.mkdirSync(path.join(root, 'seed-plan'));
      fs.writeFileSync(path.join(root, 'seed-plan', 'Car__c.json'), '{"mine":true}');
      const result = await new SeedDataStep().execute(createContext());
      expect(result.success).toBe(true);
      expect(fs.readFileSync(path.join(root, 'seed-plan', 'Car__c.json'), 'utf8')).toBe('{"mine":true}');
    });

    it('skips plan files when there is no sfdx-project.json above the sources', async () => {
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

    it('warns about objects dropped for a required lookup cycle', async () => {
      const a = { ...seedObject('A'), references: [{ field: 'B__c', target: 'B', required: true }] };
      const b = { ...seedObject('B'), references: [{ field: 'A__c', target: 'A', required: true }] };
      mockBuild.mockResolvedValue([a, b]);
      const context = createContext();
      await new SeedDataStep().execute(context);
      expect(context.logger.child('x').warn).toHaveBeenCalledWith(expect.stringContaining('B'));
    });

    it('sends no mail redirect: only the scan, schema, generate and write calls run', async () => {
      await new SeedDataStep().execute(createContext());
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('status', () => {
    const run = async (rec: Partial<PreviewOrgRecord> = {}) => {
      const context = createContext({}, rec);
      const result = await new SeedDataStep().execute(context);
      return { context, result };
    };
    const saved = (context: SetupContext) =>
      (context.storage.save as jest.Mock).mock.calls.some(([r]) => r.isSeedDone === true);

    it('seeded: inserted with zero failed, marks isSeedDone', async () => {
      const { context, result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: 'seeded', inserted: 1, failed: 0 });
      expect(saved(context)).toBe(true);
      expect(context.record?.isSeedDone).toBe(true);
    });

    it('partial: some inserted and some failed, marks isSeedDone', async () => {
      mockWrite.mockResolvedValue([{ object: 'Car__c', inserted: 4, failed: 2, ids: [], records: [] }]);
      const { context, result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: 'partial', inserted: 4, failed: 2 });
      expect(saved(context)).toBe(true);
    });

    it('failed: nothing inserted with failures, does not mark isSeedDone', async () => {
      mockWrite.mockResolvedValue([{ object: 'Car__c', inserted: 0, failed: 6, ids: [], records: [] }]);
      const { context, result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: 'failed', inserted: 0, failed: 6 });
      expect(context.storage.save).not.toHaveBeenCalled();
      expect(context.record?.isSeedDone).toBeUndefined();
    });

    it('failed: an exception is swallowed, reported as success with status failed, not marked done', async () => {
      mockBuild.mockRejectedValue(new Error('describe exploded'));
      const { context, result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ status: 'failed' });
      expect(context.storage.save).not.toHaveBeenCalled();
    });

    it('skipped: no referenced objects, does not mark isSeedDone', async () => {
      mockScan.mockResolvedValue(usage([], []));
      const { context, result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: 'skipped', inserted: 0 });
      expect(saved(context)).toBe(false);
      expect(context.record?.isSeedDone).toBeUndefined();
    });

    it('skipped: no seedable objects, does not mark isSeedDone', async () => {
      mockBuild.mockResolvedValue([]);
      const { context, result } = await run();
      expect(result.data).toMatchObject({ status: 'skipped', inserted: 0 });
      expect(saved(context)).toBe(false);
      expect(context.record?.isSeedDone).toBeUndefined();
    });

    it('skipped: objects planned but nothing written, does not mark isSeedDone', async () => {
      mockWrite.mockResolvedValue([{ object: 'Car__c', inserted: 0, failed: 0, ids: [], records: [] }]);
      const { context, result } = await run();
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: 'skipped', inserted: 0, failed: 0 });
      expect(context.storage.save).not.toHaveBeenCalled();
      expect(context.record?.isSeedDone).toBeUndefined();
    });
  });

  describe('abort', () => {
    it('uses a 5 minute timeout', () => {
      expect((new SeedDataStep() as unknown as { config: { timeout: number } }).config.timeout).toBe(5 * 60 * 1000);
    });

    it('aborts the running writer when the timeout fires, and does not mark isSeedDone', async () => {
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
        expect(result.data).toMatchObject({ status: 'failed' });
        expect(context.storage.save).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('aborts the previous run when a new run starts on the same step', async () => {
      const signals: AbortSignal[] = [];
      let release: (() => void) | undefined;
      mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
        signals.push(options.signal!);
        await new Promise<void>(resolve => (release = resolve));
        return [{ object: 'Car__c', inserted: 2, failed: 0, ids: [], records: [] }];
      });
      const step = new SeedDataStep();
      const firstContext = createContext();
      const first = step.execute(firstContext);
      await new Promise(r => setImmediate(r));
      mockWrite.mockImplementationOnce(async (_c, _p, _o, _r, options: WriteOptions) => {
        signals.push(options.signal!);
        return [written('Car__c', 'a01')];
      });
      await step.execute(createContext());
      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);
      release?.();
      const result = await first;
      expect(result.data).toMatchObject({ status: 'failed', inserted: 2 });
      expect(firstContext.storage.save).not.toHaveBeenCalled();
    });
  });

  describe('afterExecute / errors', () => {
    it('swallows errors and reports success', async () => {
      mockBuild.mockRejectedValue(new Error('describe exploded'));
      const context = createContext();
      const result = await new SeedDataStep().execute(context);
      expect(result.success).toBe(true);
      expect(result.message).toContain('describe exploded');
      expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining('describe exploded'));
    });

    it('keeps going when saving the status fails', async () => {
      const context = createContext();
      (context.storage.save as jest.Mock).mockRejectedValue(new Error('disk full'));
      const result = await new SeedDataStep().execute(context);
      expect(result.success).toBe(true);
      expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining('disk full'));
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

  it('reports outcome skipped with zero counters from the stub', async () => {
    const result = await new SeedDataStep().execute(createContext());
    expect(result.data).toMatchObject({ outcome: 'skipped', succeeded: 0, failed: 0 });
  });

  it('keeps the pipeline successful and reports outcome failed when doExecute throws', async () => {
    const step = new SeedDataStep();
    jest
      .spyOn(step as unknown as { doExecute: () => Promise<unknown> }, 'doExecute')
      .mockRejectedValue(new Error('boom'));
    const result = await step.execute(createContext());
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ outcome: 'failed', succeeded: 0, failed: 0 });
    expect(result.message).toContain('boom');
  });
});
