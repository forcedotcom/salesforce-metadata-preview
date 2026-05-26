import { Org } from '@salesforce/core';
import {
  UIService,
  ILogger,
  IFileSystem,
  IPreviewOrgStore,
  IPlatformContext,
  ITelemetry,
  ISourceOrgResolver
} from '../../../../src/sdk';
import { DeployMetadataStep } from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadataStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { deployMetadata } from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata', () => ({
  deployMetadata: jest.fn()
}));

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

describe('DeployMetadataStep', () => {
  const mockDeployMetadata = deployMetadata as jest.MockedFunction<typeof deployMetadata>;

  const createContext = (): SetupContext => {
    const uiService: UIService = {
      showError: jest.fn(),
      showWarning: jest.fn(),
      showInfo: jest.fn(),
      withProgress: jest.fn(
        async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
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
      results: new Map(),
      org: {
        getOrgId: jest.fn(() => '00Dxx0000000001AAA')
      } as unknown as Org
    };
  };

  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });

  afterEach(() => {
    disposeTestLogger();
  });

  it('shouldExecute returns false when org is missing', async () => {
    const step = new DeployMetadataStep(mockLogger);
    const context = createContext();
    context.org = undefined;

    await expect(step.shouldExecute(context)).resolves.toBe(false);
  });

  it('shouldExecute returns false when deployment already done', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockResolvedValue({
      orgId: '00Dxx0000000001AAA',
      isDeploymentDone: true,
      isDirty: false
    });

    const step = new DeployMetadataStep(mockLogger);
    await expect(step.shouldExecute(createContext())).resolves.toBe(false);
  });

  it('shouldExecute returns true when metadata store read fails', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockRejectedValue(new Error('store error'));

    const step = new DeployMetadataStep(mockLogger);
    await expect(step.shouldExecute(createContext())).resolves.toBe(true);
  });

  it('shouldExecute returns true when org is dirty', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockResolvedValue({
      orgId: '00Dxx0000000001AAA',
      isDeploymentDone: true,
      isDirty: true
    });

    const step = new DeployMetadataStep(mockLogger);
    await expect(step.shouldExecute(createContext())).resolves.toBe(true);
  });

  it('returns failure when org is required but missing', async () => {
    const step = new DeployMetadataStep(mockLogger);
    const context = createContext();
    context.org = undefined;

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toContain('requires an org');
  });

  it('returns failure and shows UI error when deployment fails', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: { success: false }
    } as any);

    const step = new DeployMetadataStep(mockLogger);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(context.platform.ui.showError).toHaveBeenCalledWith('Deployment failed. Preview will not be opened.');
  });

  it('returns success and saves deployment status when deployment succeeds', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: { success: true }
    } as any);
    (mockPreviewOrgStore.get as jest.Mock).mockResolvedValue({ orgId: '00Dxx0000000001AAA' });

    const step = new DeployMetadataStep(mockLogger);
    const context = createContext();
    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockDeployMetadata).toHaveBeenCalled();
    expect(mockPreviewOrgStore.save).toHaveBeenCalledWith(
      '00Dxx0000000001AAA',
      expect.objectContaining({ isDeploymentDone: true, isDirty: false })
    );
  });
});
