import { Connection } from '@salesforce/core';
import { SetupContext } from '../../../../../src/runtime/orchestrator/contracts/setupContext';
import { SeedDataStep } from '../../../../../src/runtime/orchestrator/steps/seedData/seedDataStep';
import { RECORDS_PER_OBJECT } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import { StepName } from '../../../../../src/runtime/orchestrator/steps/stepNameEnum';
import { PreviewOrgRecord } from '../../../../../src/sdk/previewStorage';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

describe('SeedDataStep (skeleton)', () => {
  const baseRecord = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dxx0000000001AAA',
    username: 'preview@example.com',
    recordId: 'a00xx0000000001AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    userId: '005xx0000000001AAA',
    ...overrides
  });

  const createContext = (overrides: Partial<SetupContext> = {}, record: Partial<PreviewOrgRecord> = {}): SetupContext =>
    ({
      assignPermsets: true,
      uiService: { withProgress: jest.fn(async (_t: string, cb: () => Promise<unknown>) => cb()) },
      logger: createStubLogger(),
      storage: { list: jest.fn(), get: jest.fn(), save: jest.fn(), delete: jest.fn() },
      projectFiles: { getSourcePaths: jest.fn(async () => ({ fsPaths: [] })), listPermissionSets: jest.fn() },
      results: new Map(),
      connection: {} as Connection,
      record: baseRecord(record),
      ...overrides
    }) as unknown as SetupContext;

  it('has the seedData step name', () => {
    expect(new SeedDataStep().name).toBe(StepName.SeedData);
  });

  it('records per object is fixed at 6', () => {
    expect(RECORDS_PER_OBJECT).toBe(6);
  });

  it('shouldExecute requires connection and record', () => {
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
  });

  it('execute succeeds and does not mark seed done yet', async () => {
    const context = createContext();
    const result = await new SeedDataStep().execute(context);
    expect(result.success).toBe(true);
    expect(context.storage.save).not.toHaveBeenCalled();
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
});
