import { Connection } from '@salesforce/core';
import { IUIService } from '../../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../../src/sdk/projectFiles';
import { AssignPermissionsStep } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermissionsStep';
import { StepName } from '../../../../src/runtime/orchestrator/steps/stepNameEnum';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { assignPermset } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

jest.mock('../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset', () => ({
  assignPermset: jest.fn()
}));

describe('AssignPermissionsStep', () => {
  const mockAssignPermset = assignPermset as jest.MockedFunction<typeof assignPermset>;

  const createUiService = (): IUIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(async <T>(_title: string, cb: () => Promise<T>): Promise<T> =>
      cb()
    ) as unknown as IUIService['withProgress']
  });

  const createStorage = (): IPreviewStorage & { saveMock: jest.Mock } => {
    const saveMock = jest.fn(async () => undefined);
    return {
      list: jest.fn(async () => []),
      get: jest.fn(async () => undefined),
      save: saveMock,
      delete: jest.fn(async () => undefined),
      saveMock
    };
  };

  const createProjectFiles = (permsets: string[] = []): IProjectFiles & { listPermissionSetsMock: jest.Mock } => {
    const listPermissionSetsMock = jest.fn(async () => permsets);
    return {
      getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
      listPermissionSets: listPermissionSetsMock,
      listPermissionSetsMock
    };
  };

  const baseRecord = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dxx0000000001AAA',
    username: 'preview@example.com',
    recordId: 'a00xx0000000001AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    userId: '005xx0000000001AAA',
    ...overrides
  });

  const createContext = (
    permsets: string[] = [],
    recordOverrides: Partial<PreviewOrgRecord> = {}
  ): SetupContext & {
    storage: ReturnType<typeof createStorage>;
    projectFiles: ReturnType<typeof createProjectFiles>;
  } => ({
    assignPermsets: true,
    uiService: createUiService(),
    logger: createStubLogger(),
    storage: createStorage(),
    projectFiles: createProjectFiles(permsets),
    results: new Map(),
    connection: {} as Connection,
    record: baseRecord(recordOverrides)
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    // restoreAllMocks doesn't reset the module-level assignPermset mock's call
    // history — clear it so cross-test call counts don't leak.
    mockAssignPermset.mockReset();
  });

  it('shouldExecute requires connection, record, and assignPermsets', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext();
    expect(await step.shouldExecute(context)).toBe(true);
    context.assignPermsets = false;
    expect(await step.shouldExecute(context)).toBe(false);
    context.assignPermsets = true;
    context.connection = undefined;
    expect(await step.shouldExecute(context)).toBe(false);
    context.connection = {} as Connection;
    context.record = undefined;
    expect(await step.shouldExecute(context)).toBe(false);
  });

  it('returns success no-op when no permission sets are found', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext([]);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(result.message).toBe('No permission sets to assign');
    expect(mockAssignPermset).not.toHaveBeenCalled();
  });

  it('filters by allowlist and denylist before assignment', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin', 'Viewer', 'Other']);
    context.stepConfigs = {
      [StepName.AssignPermissions]: {
        allowedPermsets: ['Admin', 'Viewer'],
        excludedPermsets: ['Viewer']
      }
    } as any;

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockAssignPermset).toHaveBeenCalledWith(
      context.connection,
      '005xx0000000001AAA',
      'preview@example.com',
      ['Admin'],
      context.logger
    );
  });

  it('persists isPermsetAssignmentDone via storage on success', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin']);

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(context.storage.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: '00Dxx0000000001AAA', isPermsetAssignmentDone: true })
    );
    expect(context.record?.isPermsetAssignmentDone).toBe(true);
  });

  it('skips execution when permission sets already assigned', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext([], { isPermsetAssignmentDone: true });

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(false);
  });

  it('proceeds with assignment when isPermsetAssignmentDone is false/undefined', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin'], { isPermsetAssignmentDone: false });

    const shouldExecute = await step.shouldExecute(context);

    expect(shouldExecute).toBe(true);
  });

  it('reads permission set names from projectFiles.listPermissionSets', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['One', 'Two']);

    await step.execute(context);

    expect(context.projectFiles.listPermissionSetsMock).toHaveBeenCalled();
    expect(mockAssignPermset).toHaveBeenCalledWith(
      context.connection,
      '005xx0000000001AAA',
      'preview@example.com',
      ['One', 'Two'],
      context.logger
    );
  });

  it('reports the perms stage when the step executes', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin']);
    const reportPerms = jest.fn();
    context.stagePlanner = { reportPerms } as any;

    await step.execute(context);

    expect(reportPerms).toHaveBeenCalledTimes(1);
  });

  it('does NOT report the perms stage when assignPermsets is off', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin']);
    context.assignPermsets = false;
    const reportPerms = jest.fn();
    context.stagePlanner = { reportPerms } as any;

    expect(await step.shouldExecute(context)).toBe(false);
    expect(reportPerms).not.toHaveBeenCalled();
  });

  it('does NOT report the perms stage when permsets already assigned', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin'], { isPermsetAssignmentDone: true });
    const reportPerms = jest.fn();
    context.stagePlanner = { reportPerms } as any;

    expect(await step.shouldExecute(context)).toBe(false);
    expect(reportPerms).not.toHaveBeenCalled();
  });

  it('fails clearly when the record has no userId (cannot resolve assignee)', async () => {
    const step = new AssignPermissionsStep();
    const context = createContext(['Admin'], { userId: undefined });

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/missing userId/i);
    expect(mockAssignPermset).not.toHaveBeenCalled();
  });
});
