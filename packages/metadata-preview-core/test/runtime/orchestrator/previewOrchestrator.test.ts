import { Org } from '@salesforce/core';
import {
  UIService,
  ILogger,
  IFileSystem,
  IPreviewOrgStore,
  ISourceOrgResolver,
  ITelemetry,
  IPlatformContext
} from '../../../src/sdk';
import { PreviewOrgLoader } from '../../../src/runtime/orgManager/previewOrgLoader';
import { PreviewOrchestrator } from '../../../src/runtime/orchestrator/previewOrchestrator';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { SetupStepStrategy } from '../../../src/runtime/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { OrgUtilsImpl } from '../../../src/runtime/utils/orgUtilsImpl';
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

const mockPreviewOrgLoader = { load: jest.fn() } as unknown as PreviewOrgLoader;
const mockSourceOrgResolver: ISourceOrgResolver = { getDefaultSourceOrg: jest.fn() };

const createUiService = (): UIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, callback: () => Promise<T>): Promise<T> => callback()
  ) as unknown as UIService['withProgress']
});

const mockTelemetry: ITelemetry = {
  sendEvent: jest.fn(),
  sendError: jest.fn(),
  startOperation: jest.fn(() => () => undefined)
};

const createPlatform = (uiService?: UIService): IPlatformContext => ({
  fileSystem: mockFileSystem,
  logger: mockLogger,
  telemetry: mockTelemetry,
  ui: uiService ?? createUiService(),
  previewOrgStore: mockPreviewOrgStore,
  sourceOrgResolver: mockSourceOrgResolver
});

const createOrgManager = (platform: IPlatformContext) => new OrgManager(platform, mockPreviewOrgLoader);

const createOrchestrator = (uiService?: UIService) => {
  const platform = createPlatform(uiService);
  return new PreviewOrchestrator(platform, createOrgManager(platform));
};

const mockSourceOrg = {
  getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
  getUsername: jest.fn(() => 'source@example.com')
} as unknown as Org;

const createStep = (
  name: string
): SetupStepStrategy & {
  executeMock: jest.Mock<Promise<SetupStepResult>, [SetupContext]>;
  shouldExecuteMock: jest.Mock<boolean | Promise<boolean>, [SetupContext]>;
} => {
  const shouldExecuteMock = jest.fn<boolean | Promise<boolean>, [SetupContext]>(() => true);
  const executeMock = jest.fn<Promise<SetupStepResult>, [SetupContext]>(async () => ({
    success: true,
    message: `${name}-ok`
  }));
  return { name, shouldExecute: shouldExecuteMock, execute: executeMock, shouldExecuteMock, executeMock };
};

describe('PreviewOrchestrator', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('registers default setup steps', () => {
    const orchestrator = createOrchestrator();
    const names = orchestrator
      .getStepRegistry()
      .getSteps()
      .map(step => step.name);
    expect(names).toEqual(['getOrCreateOrg', 'deployMetadata', 'assignPermissions']);
  });

  it('executes registered steps in order and returns context org', async () => {
    const org = { getUsername: jest.fn(() => 'test@example.com') } as unknown as Org;
    const orchestrator = createOrchestrator();
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    s1.executeMock.mockImplementation(async context => {
      context.org = org;
      return { success: true };
    });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg(mockSourceOrg, '/tmp/src', true, {
      deployMetadata: { timeout: 1234 }
    });

    expect(result).toBeInstanceOf(OrgUtilsImpl);
    expect(s1.shouldExecuteMock).toHaveBeenCalled();
    expect(s2.shouldExecuteMock).toHaveBeenCalled();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).toHaveBeenCalledTimes(1);
  });

  it('skips steps when shouldExecute is false', async () => {
    const orchestrator = createOrchestrator();
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const skipped = createStep('skip');
    skipped.shouldExecuteMock.mockResolvedValue(false);
    const executed = createStep('run');

    registry.register(skipped);
    registry.register(executed);

    await orchestrator.setupPreviewOrg(mockSourceOrg, '/tmp/src');

    expect(skipped.executeMock).not.toHaveBeenCalled();
    expect(executed.executeMock).toHaveBeenCalledTimes(1);
  });

  it('stops executing when a step fails', async () => {
    const orchestrator = createOrchestrator();
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    s1.executeMock.mockResolvedValue({ success: false, message: 'failed' });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg(mockSourceOrg, '/tmp/src');

    expect(result).toBeUndefined();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).not.toHaveBeenCalled();
  });
});
