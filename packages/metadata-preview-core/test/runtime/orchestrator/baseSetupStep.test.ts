import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage } from '../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../src/sdk/projectFiles';
import { BaseSetupStep } from '../../../src/runtime/orchestrator/base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { BaseStepConfig } from '../../../src/runtime/orchestrator/contracts/setupStepConfig';
import { createStubLogger } from '../../helpers/loggerTestUtils';

class TestStep extends BaseSetupStep {
  readonly name = 'testStep';
  doExecuteMock = jest.fn<Promise<SetupStepResult>, [SetupContext]>();
  beforeExecuteMock = jest.fn<Promise<void>, [SetupContext]>();
  afterExecuteMock = jest.fn<Promise<void>, [SetupContext, SetupStepResult]>();

  constructor(config?: BaseStepConfig) {
    super('TestStep', config);
  }

  shouldExecute(): boolean {
    return true;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    return this.doExecuteMock(context);
  }

  protected async beforeExecute(context: SetupContext): Promise<void> {
    await this.beforeExecuteMock(context);
  }

  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    await this.afterExecuteMock(context, result);
  }

  callRequireConnection(context: SetupContext): SetupStepResult | null {
    return this.requireConnection(context);
  }

  callGetStepConfig<T extends BaseStepConfig>(context: SetupContext): T | undefined {
    return this.getStepConfig<T>(context);
  }

  callMergeConfig<T extends BaseStepConfig>(defaultConfig: T, context: SetupContext): T {
    return this.mergeConfig(defaultConfig, context);
  }
}

const createUiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, callback: () => Promise<T>): Promise<T> => callback()
  ) as unknown as IUIService['withProgress']
});

const createStorage = (): IPreviewStorage => ({
  list: jest.fn(async () => []),
  get: jest.fn(async () => undefined),
  save: jest.fn(async () => undefined),
  delete: jest.fn(async () => undefined)
});

const createProjectFiles = (): IProjectFiles => ({
  getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
  listPermissionSets: jest.fn(async () => [])
});

const createContext = (): SetupContext => ({
  assignPermsets: false,
  uiService: createUiService(),
  logger: createStubLogger(),
  storage: createStorage(),
  projectFiles: createProjectFiles(),
  results: new Map()
});

describe('BaseSetupStep', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('skips execution when disabled', async () => {
    const step = new TestStep({ enabled: false });
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(result.message).toBe('Step skipped (disabled)');
    expect(step.doExecuteMock).not.toHaveBeenCalled();
  });

  it('executes hooks and step implementation', async () => {
    const step = new TestStep();
    const context = createContext();
    step.beforeExecuteMock.mockResolvedValue(undefined);
    step.doExecuteMock.mockResolvedValue({ success: true, message: 'ok' });
    step.afterExecuteMock.mockResolvedValue(undefined);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(step.beforeExecuteMock).toHaveBeenCalledWith(context);
    expect(step.doExecuteMock).toHaveBeenCalledWith(context);
    expect(step.afterExecuteMock).toHaveBeenCalledWith(context, { success: true, message: 'ok' });
  });

  it('retries according to maxRetries', async () => {
    const step = new TestStep({ maxRetries: 2, timeout: 0 });
    const context = createContext();
    const error = new Error('transient');

    step.doExecuteMock.mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValue({
      success: true,
      message: 'finally'
    });

    const execution = step.execute(context);
    await jest.runAllTimersAsync();
    const result = await execution;

    expect(result.success).toBe(true);
    expect(step.doExecuteMock).toHaveBeenCalledTimes(3);
  });

  it('returns failure result on unhandled error and shows UI error', async () => {
    const step = new TestStep({ maxRetries: 0, timeout: 0 });
    const context = createContext();
    const error = new Error('boom');
    step.doExecuteMock.mockRejectedValue(error);

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toBe('boom');
    expect((context.uiService.showError as jest.Mock).mock.calls[0][0]).toContain("Step 'testStep' failed: boom");
  });

  it('fails with timeout error when execution exceeds timeout', async () => {
    const step = new TestStep({ timeout: 1000, maxRetries: 0 });
    const context = createContext();
    step.doExecuteMock.mockImplementation(
      () =>
        new Promise<SetupStepResult>(resolve => {
          setTimeout(() => resolve({ success: true, message: 'late' }), 5000);
        })
    );

    const execution = step.execute(context);
    await jest.advanceTimersByTimeAsync(1001);
    const result = await execution;

    expect(result.success).toBe(false);
    expect(result.message).toContain('Timed out after');
  });

  it('requireConnection returns failure when connection or record missing', () => {
    const step = new TestStep();
    const context = createContext();

    const result = step.callRequireConnection(context);

    expect(result).toEqual({
      success: false,
      message: "Step 'testStep' requires a connection",
      error: undefined
    });
  });

  it('getStepConfig and mergeConfig use context override', () => {
    const step = new TestStep();
    const context = createContext();
    context.stepConfigs = {
      testStep: {
        timeout: 5000,
        enabled: true
      }
    };

    const cfg = step.callGetStepConfig<BaseStepConfig>(context);
    const merged = step.callMergeConfig({ timeout: 1000, maxRetries: 1 }, context);

    expect(cfg?.timeout).toBe(5000);
    expect(merged.timeout).toBe(5000);
    expect(merged.maxRetries).toBe(1);
  });
});
