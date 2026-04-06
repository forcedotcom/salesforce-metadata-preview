import { Org } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
import { AssignPermissionsStep } from '../../../src/orchestrator/steps/assignPermissions/assignPermissionsStep';
import { SetupContext } from '../../../src/orchestrator/contracts/setupContext';
import { assignPermset } from '../../../src/orchestrator/steps/assignPermissions/assignPermset';
import { scanPermissionSets } from '../../../src/orchestrator/steps/assignPermissions/permissionSetScanner';
import { PreviewOrgConfig } from '../../../src/config/previewOrgConfig';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../src/orchestrator/steps/assignPermissions/assignPermset', () => ({
  assignPermset: jest.fn()
}));

jest.mock('../../../src/orchestrator/steps/assignPermissions/permissionSetScanner', () => ({
  scanPermissionSets: jest.fn()
}));

describe('AssignPermissionsStep', () => {
  const mockAssignPermset = assignPermset as jest.MockedFunction<typeof assignPermset>;
  const mockScanPermissionSets = scanPermissionSets as jest.MockedFunction<typeof scanPermissionSets>;

  const createContext = (): SetupContext => {
    const uiService: UIService = {
      showError: jest.fn(),
      showWarning: jest.fn(),
      showInfo: jest.fn(),
      withProgress: jest.fn(
        async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
      ) as unknown as UIService['withProgress']
    };

    return {
      projectSourcePath: '/tmp/project',
      assignPermsets: true,
      uiService,
      results: new Map(),
      org: {
        getOrgId: jest.fn(() => '00Dxx0000000001AAA')
      } as unknown as Org
    };
  };

  beforeEach(() => {
    initializeTestLogger();
    jest.restoreAllMocks();
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      set: jest.fn(),
      write: jest.fn(async () => undefined)
    } as any);
  });

  afterEach(() => {
    disposeTestLogger();
  });

  it('shouldExecute requires both org and assignPermsets', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext();
    expect(await step.shouldExecute(context)).toBe(true);
    context.assignPermsets = false;
    expect(await step.shouldExecute(context)).toBe(false);
    context.assignPermsets = true;
    context.org = undefined;
    expect(await step.shouldExecute(context)).toBe(false);
  });

  it('returns success no-op when no permission sets are found', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext();
    mockScanPermissionSets.mockReturnValue([]);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(result.message).toBe('No permission sets to assign');
    expect(mockAssignPermset).not.toHaveBeenCalled();
  });

  it('filters by allowlist and denylist before assignment', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext();
    context.stepConfigs = {
      assignPermissions: {
        allowedPermsets: ['Admin', 'Viewer'],
        excludedPermsets: ['Viewer']
      }
    } as any;
    mockScanPermissionSets.mockReturnValue(['Admin', 'Viewer', 'Other']);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockAssignPermset).toHaveBeenCalledWith(context.org as Org, ['Admin']);
  });

  it('writes assignment completion flag after success', async () => {
    const configSet = jest.fn();
    const configWrite = jest.fn(async () => undefined);
    (PreviewOrgConfig.create as jest.Mock).mockResolvedValue({
      set: configSet,
      write: configWrite
    } as any);

    const step = new AssignPermissionsStep();
    const context = createContext();
    mockScanPermissionSets.mockReturnValue(['Admin']);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(configSet).toHaveBeenCalledWith('isPermsetAssignmentDone', true);
    expect(configWrite).toHaveBeenCalled();
  });

  it('skips execution when permission sets already assigned', async () => {
    const configGet = jest.fn().mockReturnValue(true);
    (PreviewOrgConfig.create as jest.Mock).mockResolvedValue({
      get: configGet
    } as any);

    const step = new AssignPermissionsStep();
    const context = createContext();

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(false);
    expect(configGet).toHaveBeenCalledWith('isPermsetAssignmentDone');
  });

  it('proceeds with assignment when isPermsetAssignmentDone is false', async () => {
    const configGet = jest.fn().mockReturnValue(false);
    (PreviewOrgConfig.create as jest.Mock).mockResolvedValue({
      get: configGet
    } as any);

    const step = new AssignPermissionsStep();
    const context = createContext();

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(true);
    expect(configGet).toHaveBeenCalledWith('isPermsetAssignmentDone');
  });

  it('proceeds with assignment when config read fails', async () => {
    (PreviewOrgConfig.create as jest.Mock).mockRejectedValue(new Error('Config read error'));

    const step = new AssignPermissionsStep();
    const context = createContext();

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(true);
  });
});
