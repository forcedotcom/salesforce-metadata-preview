import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage } from '../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../src/sdk/projectFiles';
import { BaseSetupStep } from '../../../src/runtime/orchestrator/base/baseSetupStep';
import {
  SetupContext,
  SetupStepResult,
  SetupStepTelemetry
} from '../../../src/runtime/orchestrator/contracts/setupContext';
import { BaseStepConfig } from '../../../src/runtime/orchestrator/contracts/setupStepConfig';
import { createStubLogger } from '../../helpers/loggerTestUtils';

class TestStep extends BaseSetupStep {
  readonly name = 'testStep';
  doExecuteMock = jest.fn<Promise<SetupStepResult>, [SetupContext, AbortSignal]>();
  beforeExecuteMock = jest.fn<Promise<void>, [SetupContext]>();
  afterExecuteMock = jest.fn<Promise<void>, [SetupContext, SetupStepResult]>();
  /** Test hook to control retryability; mirrors a subclass override. */
  isRetryableMock = jest.fn<boolean, [unknown]>(() => false);
  onTimeoutMock = jest.fn<void, [SetupContext]>();

  constructor(config?: BaseStepConfig) {
    super('TestStep', config);
  }

  shouldExecute(): boolean {
    return true;
  }

  protected onTimeout(context: SetupContext): void {
    this.onTimeoutMock(context);
  }

  protected isRetryable(error: unknown): boolean {
    return this.isRetryableMock(error);
  }

  protected async doExecute(context: SetupContext, signal: AbortSignal): Promise<SetupStepResult> {
    return this.doExecuteMock(context, signal);
  }

  protected async beforeExecute(context: SetupContext): Promise<void> {
    await this.beforeExecuteMock(context);
  }

  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    await this.afterExecuteMock(context, result);
  }

  callCreateSuccessResult(message: string, data?: unknown, telemetry?: SetupStepTelemetry): SetupStepResult {
    return this.createSuccessResult(message, data, telemetry);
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
    expect(step.doExecuteMock).toHaveBeenCalledWith(context, expect.any(AbortSignal));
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

  describe('abort signal', () => {
    const hang = (step: TestStep) =>
      step.doExecuteMock.mockImplementation(() => new Promise<SetupStepResult>(() => undefined));

    it('aborts the signal when the timeout fires', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 0 });
      hang(step);
      const execution = step.execute(createContext());
      await jest.advanceTimersByTimeAsync(999);
      const signal = step.doExecuteMock.mock.calls[0][1];
      expect(signal.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(2);
      await execution;
      expect(signal.aborted).toBe(true);
      expect(String(signal.reason)).toContain('Timed out after');
    });

    it('gives each retry attempt a fresh, un-aborted signal', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 1 });
      step.isRetryableMock.mockReturnValue(true);
      hang(step);
      const execution = step.execute(createContext());
      await jest.advanceTimersByTimeAsync(5000);
      await execution;
      expect(step.doExecuteMock).toHaveBeenCalledTimes(2);
      const [first, second] = step.doExecuteMock.mock.calls.map(c => c[1]);
      expect(first).not.toBe(second);
      expect(first.aborted).toBe(true);
      expect(second.aborted).toBe(true);
    });

    it('passes an un-aborted signal on a retry after the first attempt failed fast', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 1 });
      step.isRetryableMock.mockReturnValue(true);
      step.doExecuteMock.mockRejectedValueOnce(new Error('x')).mockResolvedValue({ success: true });
      const execution = step.execute(createContext());
      await jest.advanceTimersByTimeAsync(10000);
      await execution;
      const [first, second] = step.doExecuteMock.mock.calls.map(c => c[1]);
      expect(first).not.toBe(second);
      expect(second.aborted).toBe(false);
    });

    it('passes a never-firing signal when no timeout is configured', async () => {
      const step = new TestStep({ timeout: 0 });
      step.doExecuteMock.mockResolvedValue({ success: true });
      await step.execute(createContext());
      const signal = step.doExecuteMock.mock.calls[0][1];
      await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(signal.aborted).toBe(false);
    });

    it('does not call afterExecute after a timeout', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 0 });
      hang(step);
      const execution = step.execute(createContext());
      await jest.advanceTimersByTimeAsync(1001);
      await execution;
      expect(step.afterExecuteMock).not.toHaveBeenCalled();
    });
  });

  describe('createSuccessResult telemetry', () => {
    it('passes telemetry through and omits it when absent', () => {
      const step = new TestStep();
      expect(step.callCreateSuccessResult('ok', { a: 1 }, { outcome: 'partial' })).toEqual({
        success: true,
        message: 'ok',
        data: { a: 1 },
        telemetry: { outcome: 'partial' }
      });
      expect(step.callCreateSuccessResult('ok')).not.toHaveProperty('telemetry');
    });
  });

  describe('onTimeout hook', () => {
    const hang = (step: TestStep) =>
      step.doExecuteMock.mockImplementation(() => new Promise<SetupStepResult>(() => undefined));

    it('times out with a no-op onTimeout', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 0 });
      hang(step);

      const execution = step.execute(createContext());
      await jest.advanceTimersByTimeAsync(1001);
      const result = await execution;

      expect(result.success).toBe(false);
      expect(result.message).toContain('Timed out after');
    });

    it('still settles with the timeout error and warns when onTimeout throws', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 0 });
      const context = createContext();
      hang(step);
      step.onTimeoutMock.mockImplementation(() => {
        throw new Error('hook boom');
      });

      const execution = step.execute(context);
      await jest.advanceTimersByTimeAsync(1001);
      const result = await execution;

      expect(result.success).toBe(false);
      expect(result.message).toContain('Timed out after');
      expect(context.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('onTimeout hook threw'),
        expect.objectContaining({ error: 'hook boom' })
      );
    });

    it('calls onTimeout exactly once with the context', async () => {
      const step = new TestStep({ timeout: 1000, maxRetries: 0 });
      const context = createContext();
      hang(step);

      const execution = step.execute(context);
      await jest.advanceTimersByTimeAsync(5000);
      await execution;

      expect(step.onTimeoutMock).toHaveBeenCalledTimes(1);
      expect(step.onTimeoutMock).toHaveBeenCalledWith(context);
    });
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
