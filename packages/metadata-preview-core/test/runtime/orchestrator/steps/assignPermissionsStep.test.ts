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
import { AssignPermissionsStep } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermissionsStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { assignPermset } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset';
import { scanPermissionSets } from '../../../../src/runtime/orchestrator/steps/assignPermissions/permissionSetScanner';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset', () => ({
  assignPermset: jest.fn()
}));

jest.mock('../../../../src/runtime/orchestrator/steps/assignPermissions/permissionSetScanner', () => ({
  scanPermissionSets: jest.fn()
}));

describe('AssignPermissionsStep', () => {
  const mockAssignPermset = assignPermset as jest.MockedFunction<typeof assignPermset>;
  const mockScanPermissionSets = scanPermissionSets as jest.MockedFunction<typeof scanPermissionSets>;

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
      assignPermsets: true,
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

  it('shouldExecute requires both org and assignPermsets', async () => {
    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();
    expect(await step.shouldExecute(context)).toBe(true);
    context.assignPermsets = false;
    expect(await step.shouldExecute(context)).toBe(false);
    context.assignPermsets = true;
    context.org = undefined;
    expect(await step.shouldExecute(context)).toBe(false);
  });

  it('returns success no-op when no permission sets are found', async () => {
    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();
    mockScanPermissionSets.mockResolvedValue([]);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(result.message).toBe('No permission sets to assign');
    expect(mockAssignPermset).not.toHaveBeenCalled();
  });

  it('filters by allowlist and denylist before assignment', async () => {
    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();
    context.stepConfigs = {
      assignPermissions: {
        allowedPermsets: ['Admin', 'Viewer'],
        excludedPermsets: ['Viewer']
      }
    } as any;
    mockScanPermissionSets.mockResolvedValue(['Admin', 'Viewer', 'Other']);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockAssignPermset).toHaveBeenCalledWith(context.org as Org, ['Admin'], mockLogger);
  });

  it('writes assignment completion flag after success', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockResolvedValue({ orgId: '00Dxx0000000001AAA' });

    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();
    mockScanPermissionSets.mockResolvedValue(['Admin']);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockPreviewOrgStore.save).toHaveBeenCalledWith(
      '00Dxx0000000001AAA',
      expect.objectContaining({
        isPermsetAssignmentDone: true
      })
    );
  });

  it('skips execution when permission sets already assigned', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockResolvedValue({
      orgId: '00Dxx0000000001AAA',
      isPermsetAssignmentDone: true
    });

    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(false);
    expect(mockPreviewOrgStore.get).toHaveBeenCalledWith('00Dxx0000000001AAA');
  });

  it('proceeds with assignment when isPermsetAssignmentDone is false', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockResolvedValue({
      orgId: '00Dxx0000000001AAA',
      isPermsetAssignmentDone: false
    });

    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(true);
    expect(mockPreviewOrgStore.get).toHaveBeenCalledWith('00Dxx0000000001AAA');
  });

  it('proceeds with assignment when metadata read fails', async () => {
    (mockPreviewOrgStore.get as jest.Mock).mockRejectedValue(new Error('Store read error'));

    const step = new AssignPermissionsStep(mockLogger);
    const context = createContext();

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(true);
  });
});
