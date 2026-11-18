import { AuthInfo, Connection } from '@salesforce/core';
import { PreviewEngine } from '../../src/engine/PreviewEngine';
import { IUIService } from '../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../src/sdk/previewStorage';
import { IProjectFiles } from '../../src/sdk/projectFiles';
import { PluginManager } from '../../src/runtime/pluginManager';
import { createOrg } from '../../src/runtime/orgManager/createOrg';
import { createStubLogger } from '../helpers/loggerTestUtils';

// resolveAppUrl through the REAL OrgManager. Only the plugin lookup and the
// preview-org Connection are stubbed. resolveAppUrl has no step retry, so this
// pins what a user sees when the reuse check is inconclusive versus when the
// org is confirmed gone.
jest.mock('../../src/runtime/pluginManager');
jest.mock('../../src/runtime/orgManager/createOrg', () => ({ createOrg: jest.fn() }));

describe('PreviewEngine.resolveAppUrl with the real OrgManager (W-24932247)', () => {
  const MockedPluginManager = PluginManager as jest.MockedClass<typeof PluginManager>;
  const mockedCreateOrg = createOrg as jest.MockedFunction<typeof createOrg>;

  const record = (createdAt: string): PreviewOrgRecord => ({
    orgId: '00Dprv000000000AAA',
    username: 'preview@example.com',
    recordId: 'a00rec000000000AAA',
    instanceUrl: 'https://preview.example.my.salesforce.com',
    sourceOrgId: '00Dsrc000000000AAA',
    createdAt
  });

  const storageWith = (seed: PreviewOrgRecord) => {
    const records = [seed];
    return {
      list: jest.fn(async () => [...records]),
      get: jest.fn(async (orgId: string) => records.find(r => r.orgId === orgId)),
      save: jest.fn(async () => undefined),
      delete: jest.fn(async (orgId: string) => {
        const i = records.findIndex(r => r.orgId === orgId);
        if (i >= 0) records.splice(i, 1);
      }),
      records
    } as IPreviewStorage & { records: PreviewOrgRecord[]; delete: jest.Mock };
  };

  const sourceConnection = {
    getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' }),
    tooling: { sobject: () => ({ retrieve: async () => ({ Status: 'CREATED', AccessToken: 'FRESH-token' }) }) }
  } as unknown as Connection;

  const ui = (): IUIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(async <T>(_t: string, fn: () => Promise<T>) => fn()) as unknown as IUIService['withProgress']
  });

  const projectFiles: IProjectFiles = {
    getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
    listPermissionSets: jest.fn(async () => []),
    readFile: jest.fn(async () => '')
  };

  const plugin = { metadata: { id: 'p' }, getMetadataUIURL: jest.fn() };

  const resolveWith = async (seed: PreviewOrgRecord, refreshError: Error) => {
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValue({ refreshAuth: jest.fn().mockRejectedValue(refreshError) } as any);
    const storage = storageWith(seed);
    const engine = new PreviewEngine({
      storage,
      projectFiles,
      getSourceConnection: async () => sourceConnection,
      logger: createStubLogger(),
      ui: ui()
    });
    const result = await engine.resolveAppUrl({ filePath: '/foo.app-meta.xml' });
    return { result, storage };
  };

  beforeEach(() => {
    jest.restoreAllMocks();
    mockedCreateOrg.mockReset();
    plugin.getMetadataUIURL.mockReset();
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
  });

  it('an inconclusive check keeps the org and returns a retryable failure', async () => {
    const { result, storage } = await resolveWith(
      record(new Date(Date.now() - 60 * 60 * 1000).toISOString()),
      Object.assign(new Error('Service unavailable'), { errorCode: 'ERROR_HTTP_503' })
    );
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.retryable).toBe(true);
      expect(result.code).toBe('PREVIEW_ORG_TEMPORARILY_UNAVAILABLE');
      expect(result.errorCode).toBe('ERROR_HTTP_503');
    }
    expect(storage.delete).not.toHaveBeenCalled();
    expect(storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
  });

  it('an old org rejected with INVALID_SESSION_ID is dropped and reports "deploy first"', async () => {
    const { result, storage } = await resolveWith(
      record(new Date(Date.now() - 60 * 60 * 1000).toISOString()),
      Object.assign(new Error('Session expired'), { errorCode: 'INVALID_SESSION_ID' })
    );
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.reason).toMatch(/deploy first/);
      expect(result.retryable).toBeUndefined();
    }
    expect(storage.records).toHaveLength(0);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });
});
