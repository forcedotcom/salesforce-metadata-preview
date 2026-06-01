import { AuthInfo, Connection } from '@salesforce/core';
import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { ILogger } from '../../../src/sdk/logger';
import { createStubLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../src/runtime/orgManager/createOrg', () => ({
  createOrg: jest.fn()
}));

describe('OrgManager', () => {
  const mockedCreateOrg = createOrg as jest.MockedFunction<typeof createOrg>;

  const createUiService = (): IUIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(
      async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
    ) as unknown as IUIService['withProgress']
  });

  const createSourceConnection = (orgId: string = '00Dsrc000000000AAA') =>
    ({
      getAuthInfoFields: jest.fn(() => ({ orgId }))
    }) as unknown as Connection;

  const createStorage = (
    records: PreviewOrgRecord[] = []
  ): IPreviewStorage & {
    listMock: jest.Mock;
    saveMock: jest.Mock;
    deleteMock: jest.Mock;
    getMock: jest.Mock;
  } => {
    const state = [...records];
    const listMock = jest.fn(async () => [...state]);
    const saveMock = jest.fn(async (record: PreviewOrgRecord) => {
      const idx = state.findIndex(r => r.orgId === record.orgId);
      if (idx >= 0) state[idx] = record;
      else state.push(record);
    });
    const deleteMock = jest.fn(async (orgId: string) => {
      const idx = state.findIndex(r => r.orgId === orgId);
      if (idx >= 0) state.splice(idx, 1);
    });
    const getMock = jest.fn(async (orgId: string) => state.find(r => r.orgId === orgId));
    return {
      list: listMock,
      save: saveMock,
      delete: deleteMock,
      get: getMock,
      listMock,
      saveMock,
      deleteMock,
      getMock
    };
  };

  const baseRecord = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dprv000000000AAA',
    username: 'preview@example.com',
    accessToken: 'token-123',
    instanceUrl: 'https://example.my.salesforce.com',
    sourceOrgId: '00Dsrc000000000AAA',
    ...overrides
  });

  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
    jest.restoreAllMocks();
    mockedCreateOrg.mockReset();
  });

  it('returns existing preview org when token is valid', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const sourceConnection = createSourceConnection('00Dsrc000000000AAA');

    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    const refreshAuth = jest.fn(async () => undefined);
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth } as any);

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle).toBeDefined();
    expect(handle?.record).toEqual(record);
    expect(refreshAuth).toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('creates a new preview org when none exists', async () => {
    const storage = createStorage([]);
    const sourceConnection = createSourceConnection();
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });

    mockedCreateOrg.mockResolvedValue(newRecord);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => undefined)
    } as any);

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(newRecord);
    expect(mockedCreateOrg).toHaveBeenCalledWith(sourceConnection, storage, logger);
  });

  it('marks preview org dirty when matching record exists', async () => {
    const record = baseRecord({ isDeploymentDone: true });
    const storage = createStorage([record]);
    const sourceConnection = createSourceConnection();

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);
    await manager.markPreviewOrgDirty();

    expect(storage.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: record.orgId,
        isDeploymentDone: false,
        isPermsetAssignmentDone: false
      })
    );
  });

  it('deleteAllPreviewOrgs deletes records matching the source org', async () => {
    const matching = baseRecord({ orgId: '00Dprv000000001AAA' });
    const otherSource = baseRecord({ orgId: '00Dprv000000002AAA', sourceOrgId: '00Dsrc999999999AAA' });
    const storage = createStorage([matching, otherSource]);
    const sourceConnection = createSourceConnection('00Dsrc000000000AAA');

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);
    await manager.deleteAllPreviewOrgs();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000001AAA');
    expect(storage.deleteMock).not.toHaveBeenCalledWith('00Dprv000000002AAA');
  });

  it('creates new preview org when no records match the source org', async () => {
    const record = baseRecord({ sourceOrgId: '00Dsrc_OTHER' });
    const storage = createStorage([record]);
    const sourceConnection = createSourceConnection('00Dsrc_CURRENT');
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', sourceOrgId: '00Dsrc_CURRENT' });
    mockedCreateOrg.mockResolvedValue(newRecord);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => undefined)
    } as any);

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('deleteAllPreviewOrgs exits when no preview orgs found', async () => {
    const storage = createStorage([]);
    const sourceConnection = createSourceConnection();

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);
    await expect(manager.deleteAllPreviewOrgs()).resolves.toBeUndefined();
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('markPreviewOrgDirty exits when no matching preview org exists', async () => {
    const storage = createStorage([]);
    const sourceConnection = createSourceConnection();

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);
    await expect(manager.markPreviewOrgDirty()).resolves.toBeUndefined();
    expect(storage.saveMock).not.toHaveBeenCalled();
  });

  it('creates new preview org when existing token is invalid', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const sourceConnection = createSourceConnection();
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });

    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => {
        throw new Error('expired');
      })
    } as any);
    mockedCreateOrg.mockResolvedValue(newRecord);

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();
    expect(handle?.record).toBe(newRecord);
    expect(mockedCreateOrg).toHaveBeenCalled();
  });

  it('skips expired records and tries the next candidate', async () => {
    const expiredDate = new Date();
    expiredDate.setDate(expiredDate.getDate() - 1);
    const expired = baseRecord({ orgId: '00Dprv000000001AAA', expiresAt: expiredDate.toISOString() });

    const storage = createStorage([expired]);
    const sourceConnection = createSourceConnection();
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });
    mockedCreateOrg.mockResolvedValue(newRecord);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => undefined)
    } as any);

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();
    expect(handle?.record).toBe(newRecord);
    expect(mockedCreateOrg).toHaveBeenCalled();
  });

  it('reuses preview org when not expired', async () => {
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 1);
    const record = baseRecord({ expiresAt: futureDate.toISOString() });

    const storage = createStorage([record]);
    const sourceConnection = createSourceConnection();

    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => undefined)
    } as any);

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();
    expect(handle?.record).toBe(record);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('returns undefined when source connection has no orgId', async () => {
    const storage = createStorage([]);
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({}))
    } as unknown as Connection;

    const manager = new OrgManager(storage, async () => sourceConnection, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();
    expect(handle).toBeUndefined();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });
});
