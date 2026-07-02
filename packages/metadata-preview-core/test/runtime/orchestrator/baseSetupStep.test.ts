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
  /** Test hook to control retryability; mirrors a subclass override. */
  isRetryableMock = jest.fn<boolean, [unknown]>(() => false);

  constructor(config?: BaseStepConfig) {
    super('TestStep', config);
  }

  shouldExecute(): boolean {
    return true;
  }

  protected isRetryable(error: unknown): boolean {
    return this.isRetryableMock(error);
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

  it('retries according to maxRetries when the error is retryable', async () => {
    const step = new TestStep({ maxRetries: 2, timeout: 0 });
    step.isRetryableMock.mockReturnValue(true);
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

  it('throws the retryable error after exhausting maxRetries', async () => {
    const step = new TestStep({ maxRetries: 1, timeout: 0 });
    step.isRetryableMock.mockReturnValue(true);
    const context = createContext();
    const error = new Error('still transient');
    step.doExecuteMock.mockRejectedValue(error);

    const execution = step.execute(context);
    await jest.runAllTimersAsync();
    const result = await execution;

    // maxRetries=1 → 1 initial attempt + 1 retry = 2 calls, then fail.
    expect(result.success).toBe(false);
    expect(step.doExecuteMock).toHaveBeenCalledTimes(2);
    expect(result.message).toBe('still transient');
  });

  it('fails fast on a non-retryable error without consuming retry attempts', async () => {
    const step = new TestStep({ maxRetries: 3, timeout: 0 });
    step.isRetryableMock.mockReturnValue(false);
    const context = createContext();
    const error = new Error('eligibility');
    step.doExecuteMock.mockRejectedValue(error);

    const execution = step.execute(context);
    await jest.runAllTimersAsync();
    const result = await execution;

    // Non-retryable → only the initial attempt runs even though maxRetries=3.
    expect(result.success).toBe(false);
    expect(step.doExecuteMock).toHaveBeenCalledTimes(1);
    expect(result.message).toBe('eligibility');
  });

  it('default isRetryable is false so a plain failure does not retry', async () => {
    // TestStep.isRetryableMock defaults to false (mirrors BaseSetupStep default).
    const step = new TestStep({ maxRetries: 2, timeout: 0 });
    const context = createContext();
    step.doExecuteMock.mockRejectedValue(new Error('boom'));

    const execution = step.execute(context);
    await jest.runAllTimersAsync();
    const result = await execution;

    expect(result.success).toBe(false);
    expect(step.doExecuteMock).toHaveBeenCalledTimes(1);
  });

  it('uses retryDelayMs as the backoff base, capped by maxRetryDelayMs', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const step = new TestStep({ maxRetries: 2, timeout: 0, retryDelayMs: 60000, maxRetryDelayMs: 60000 });
    step.isRetryableMock.mockReturnValue(true);
    const context = createContext();
    step.doExecuteMock
      .mockRejectedValueOnce(new Error('t'))
      .mockRejectedValueOnce(new Error('t'))
      .mockResolvedValue({ success: true, message: 'ok' });

    const execution = step.execute(context);
    await jest.runAllTimersAsync();
    await execution;

    // attempt 1 delay = 60000 * 2^0 = 60000; attempt 2 delay = 60000 * 2^1 = 120000 capped to 60000.
    const delays = setTimeoutSpy.mock.calls.map(c => c[1]);
    expect(delays).toContain(60000);
    // No delay should exceed the configured cap.
    expect(delays.every(d => (d ?? 0) <= 60000)).toBe(true);
  });

  it('returns the failure result on an unhandled error WITHOUT toasting (surfacing is centralized in the engine)', async () => {
    const step = new TestStep({ maxRetries: 0, timeout: 0 });
    const context = createContext();
    const error = new Error('boom');
    step.doExecuteMock.mockRejectedValue(error);

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    // The human-usable message rides on the result; the engine surfaces it once
    // (gated on the host's rendersPreviewFailures), so the step must NOT toast.
    expect(result.message).toBe('boom');
    expect(result.error).toBe(error);
    expect(context.uiService.showError).not.toHaveBeenCalled();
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
