import { Connection } from '@salesforce/core';
import { IUIService } from '../../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../../src/sdk/projectFiles';
import { GetOrCreateOrgStep } from '../../../../src/runtime/orchestrator/steps/getOrCreateOrg/getOrCreateOrgStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { OrgManager } from '../../../../src/runtime/orgManager/orgManager';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

const createUiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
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

describe('GetOrCreateOrgStep', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('executes when context connection is missing', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    expect(step.shouldExecute(createContext())).toBe(true);
  });

  it('skips when context connection already exists', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    const context = createContext();
    context.connection = {} as Connection;
    expect(step.shouldExecute(context)).toBe(false);
  });

  it('sets context connection + record and returns success', async () => {
    const connection = {} as Connection;
    const record = { orgId: 'orgX', username: 'u', accessToken: 't', instanceUrl: 'i' } as PreviewOrgRecord;
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => ({ connection, record }))
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(context.connection).toBe(connection);
    expect(context.record).toBe(record);
    expect(orgManager.getOrCreatePreviewOrg).toHaveBeenCalled();
  });

  it('returns failure and shows UI error when no org selected', async () => {
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => undefined)
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toBe('No org selected for preview');
    expect(context.uiService.showError).toHaveBeenCalledWith('No org selected for preview');
  });
});
