import {
  UIService,
  ILogger,
  IFileSystem,
  IPreviewOrgStore,
  IPlatformContext,
  ITelemetry,
  ISourceOrgResolver
} from '../../../src/sdk';
import { BaseSetupStep } from '../../../src/runtime/orchestrator/base/baseSetupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { BaseStepConfig } from '../../../src/runtime/orchestrator/contracts/setupStepConfig';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const mockFileSystem: IFileSystem = {
  exists: jest.fn(),
  existsSync: jest.fn(),
  isDirectorySync: jest.fn(),
  readDirectory: jest.fn(),
  readDirectorySync: jest.fn(),
  readFile: jest.fn(),
  readFileSync: jest.fn()
};

const mockPreviewOrgStore: IPreviewOrgStore = {
  get: jest.fn(),
  save: jest.fn(),
  delete: jest.fn(),
  list: jest.fn(),
  exists: jest.fn()
};

class TestStep extends BaseSetupStep {
  readonly name = 'testStep';
  doExecuteMock = jest.fn<Promise<SetupStepResult>, [SetupContext]>();
  beforeExecuteMock = jest.fn<Promise<void>, [SetupContext]>();
  afterExecuteMock = jest.fn<Promise<void>, [SetupContext, SetupStepResult]>();

  constructor(config?: BaseStepConfig) {
    super(mockLogger, config);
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

  callRequireOrg(context: SetupContext): SetupStepResult | null {
    return this.requireOrg(context);
  }

  callGetStepConfig<T extends BaseStepConfig>(context: SetupContext): T | undefined {
    return this.getStepConfig<T>(context);
  }

  callMergeConfig<T extends BaseStepConfig>(defaultConfig: T, context: SetupContext): T {
    return this.mergeConfig(defaultConfig, context);
  }
}

const createContext = (): SetupContext => {
  const uiService: UIService = {
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(
      async <T>(_title: string, callback: () => Promise<T>): Promise<T> => callback()
    ) as unknown as UIService['withProgress']
  };

  const telemetry: ITelemetry = {
    sendEvent: jest.fn(),
    sendError: jest.fn(),
    startOperation: jest.fn(() => () => undefined)
  };

  const sourceOrgResolver: ISourceOrgResolver = { getDefaultSourceOrg: jest.fn() };

  const platform: IPlatformContext = {
    fileSystem: mockFileSystem,
    logger: mockLogger,
    telemetry,
    ui: uiService,
    previewOrgStore: mockPreviewOrgStore,
    sourceOrgResolver
  };

  return {
    projectSourcePath: '/tmp/project',
    assignPermsets: false,
    platform,
    results: new Map()
  };
};

describe('BaseSetupStep', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    disposeTestLogger();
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
    expect((context.platform.ui.showError as jest.Mock).mock.calls[0][0]).toContain("Step 'testStep' failed: boom");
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

  it('requireOrg returns failure when org missing', () => {
    const step = new TestStep();
    const context = createContext();

    const result = step.callRequireOrg(context);

    expect(result).toEqual({
      success: false,
      message: "Step 'testStep' requires an org",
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
