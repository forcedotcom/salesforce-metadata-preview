import { Org, Connection } from '@salesforce/core';
import {
  UIService,
  ILogger,
  IFileSystem,
  IPreviewOrgStore,
  IPlatformContext,
  ITelemetry,
  ISourceOrgResolver
} from '../../../../src/sdk';
import { GetOrCreateOrgStep } from '../../../../src/runtime/orchestrator/steps/getOrCreateOrg/getOrCreateOrgStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { OrgManager } from '../../../../src/runtime/orgManager/orgManager';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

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

const mockOrgManager = {
  getOrCreatePreviewOrg: jest.fn()
} as unknown as OrgManager;

const createContext = (org?: Org): SetupContext => {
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
    org
  };
};

const mockConnection = {
  getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' })
} as unknown as Connection;

const makeSourceOrg = () =>
  ({
    getConnection: jest.fn(() => mockConnection)
  }) as unknown as Org;

describe('GetOrCreateOrgStep', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('always executes (shouldExecute always returns true)', () => {
    const step = new GetOrCreateOrgStep(mockOrgManager, mockLogger);
    expect(step.shouldExecute(createContext())).toBe(true);
    expect(step.shouldExecute(createContext({} as Org))).toBe(true);
  });

  it('returns failure when context has no source org', async () => {
    const step = new GetOrCreateOrgStep(mockOrgManager, mockLogger);
    const result = await step.execute(createContext());
    expect(result.success).toBe(false);
    expect(result.message).toContain('No source org');
  });

  it('sets context.org and returns success when org is obtained', async () => {
    const previewOrg = {} as unknown as Org;
    (mockOrgManager.getOrCreatePreviewOrg as jest.Mock).mockResolvedValue({
      org: previewOrg,
      orgId: '00Dprv000000000AAA'
    });

    const step = new GetOrCreateOrgStep(mockOrgManager, mockLogger);
    const context = createContext(makeSourceOrg());

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(context.org).toBe(previewOrg);
    expect(mockOrgManager.getOrCreatePreviewOrg).toHaveBeenCalled();
  });

  it('returns failure and shows UI error when orgManager throws', async () => {
    (mockOrgManager.getOrCreatePreviewOrg as jest.Mock).mockRejectedValue(new Error('org creation failed'));

    const step = new GetOrCreateOrgStep(mockOrgManager, mockLogger);
    const context = createContext(makeSourceOrg());

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(context.platform.ui.showError).toHaveBeenCalled();
  });

  it('returns failure when orgManager returns undefined', async () => {
    (mockOrgManager.getOrCreatePreviewOrg as jest.Mock).mockResolvedValue(undefined);

    const step = new GetOrCreateOrgStep(mockOrgManager, mockLogger);
    const result = await step.execute(createContext(makeSourceOrg()));

    expect(result.success).toBe(false);
  });
});
