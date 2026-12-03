import { AuthInfo, Connection } from '@salesforce/core';
import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { isRetryablePreviewOrgError, PreviewOrgTemporarilyUnavailableError } from '../../../src/sdk/previewOrgErrors';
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

  /**
   * Build a stub source connection whose `tooling.sobject('PreviewOrgInfo')
   * .retrieve(recordId)` resolves to (or rejects with) the supplied value.
   * `retrieveImpl` receives the recordId so tests can assert it.
   */
  const NO_ORG_ID = Symbol('no-org-id');
  const createSourceConnection = (
    orgId: string | undefined | typeof NO_ORG_ID = '00Dsrc000000000AAA',
    retrieveImpl?: (recordId: string) => Promise<Record<string, unknown>>
  ) => {
    const resolvedOrgId = orgId === NO_ORG_ID ? undefined : orgId;
    const retrieve = jest.fn(async (recordId: string) =>
      retrieveImpl ? retrieveImpl(recordId) : ({ Status: 'CREATED', AccessToken: null } as Record<string, unknown>)
    );
    const sobject = jest.fn(() => ({ retrieve }));
    return {
      conn: {
        getAuthInfoFields: jest.fn(() => ({ orgId: resolvedOrgId })),
        tooling: { sobject }
      } as unknown as Connection,
      retrieve,
      sobject
    };
  };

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
    recordId: 'a00rec000000000AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    sourceOrgId: '00Dsrc000000000AAA',
    ...overrides
  });

  // createOrg returns the minted token separately from the token-free record.
  const createOrgResult = (record: PreviewOrgRecord, accessToken = 'NEW-token') => ({ record, accessToken });

  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
    jest.restoreAllMocks();
    mockedCreateOrg.mockReset();
  });

  it('refresh-on-fetch: reuses the org and builds the Connection from the FRESH token', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn, retrieve } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token-999',
      LoginUrl: 'https://fresh.my.salesforce.com'
    }));

    const update = jest.fn();
    const authInfoSpy = jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update } as any);
    // Live token: refreshAuth resolves, so the liveness probe passes and the org is reused.
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(record);
    expect(retrieve).toHaveBeenCalledWith('a00rec000000000AAA');
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    // The Connection is built host-agnostically: AuthInfo.create gets a SYNTHETIC
    // opaque-shaped username (`<orgId>!preview`) — never the token — so
    // @salesforce/core takes its no-persist branch (no userinfo call, no save),
    // and the freshly re-fetched token is injected in memory via update().
    expect(authInfoSpy).toHaveBeenCalledWith({ username: '00Dprv000000000AAA!preview' });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'FRESH-token-999',
        instanceUrl: 'https://fresh.my.salesforce.com'
      })
    );
  });

  it('no live token on retrieve() → deletes stale record + recreates (no cached fallback)', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    // CREATED but the API returns no token. The record carries none either, so
    // there is nothing to fall back to — treat as expired and recreate.
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: null
    }));

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000000AAA');
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('reuse with an old INVALID_SESSION_ID: deletes stale record + recreates', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    const storage = createStorage([record]);
    // A confirmed INVALID_SESSION_ID on an old record is stale. This models
    // the expired-token behavior without relying on message text.
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'STALE-but-CREATED-token',
      LoginUrl: 'https://stale.my.salesforce.com'
    }));

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    // First Connection (reuse candidate) probe FAILS; the create-path Connection is fine.
    const deadConn = {
      refreshAuth: jest.fn(async () => {
        throw Object.assign(new Error('expired'), { errorCode: 'INVALID_SESSION_ID' });
      })
    };
    const liveConn = { refreshAuth: jest.fn(async () => undefined) };
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce(deadConn as any)
      .mockResolvedValue(liveConn as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    // Dead token → stale record deleted → fresh org created.
    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000000AAA');
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('indeterminate liveness (ERROR_HTTP_503) keeps the record and throws retryable — never creates', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 60_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token',
      LoginUrl: 'https://preview.my.salesforce.com'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const httpError = Object.assign(new Error('Service unavailable'), { errorCode: 'ERROR_HTTP_503' });
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({ refreshAuth: jest.fn().mockRejectedValue(httpError) } as any)
      .mockResolvedValue({ refreshAuth: jest.fn().mockResolvedValue(undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('http-error');
    expect(isRetryablePreviewOrgError(error)).toBe(true);
  });

  it('indeterminate liveness (socket reset) keeps the record and throws retryable — never creates', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 60_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token',
      LoginUrl: 'https://preview.my.salesforce.com'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const socketError = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'UND_ERR_SOCKET' }
    });
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({ refreshAuth: jest.fn().mockRejectedValue(socketError) } as any)
      .mockResolvedValue({ refreshAuth: jest.fn().mockResolvedValue(undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('transport');
    expect(isRetryablePreviewOrgError(error)).toBe(true);
  });

  it('constructed DomainNotFoundError keeps the record and throws retryable — never creates', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 60_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token',
      LoginUrl: 'https://preview.my.salesforce.com'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const dnsError = Object.assign(new Error('DNS lookup failed'), { name: 'DomainNotFoundError' });
    jest
      .spyOn(Connection, 'create')
      .mockRejectedValueOnce(dnsError)
      .mockResolvedValue({ refreshAuth: jest.fn().mockResolvedValue(undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('dns');
    expect(isRetryablePreviewOrgError(error)).toBe(true);
  });

  it('young-org INVALID_SESSION_ID is indeterminate and keeps the record', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 5_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token',
      LoginUrl: 'https://preview.my.salesforce.com'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const authError = Object.assign(new Error('Invalid session'), { errorCode: 'INVALID_SESSION_ID' });
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({ refreshAuth: jest.fn().mockRejectedValue(authError) } as any)
      .mockResolvedValue({ refreshAuth: jest.fn().mockResolvedValue(undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('auth-rejected-young');
    expect(isRetryablePreviewOrgError(error)).toBe(true);
  });

  it('old-org INVALID_SESSION_ID is expired and deletes the record before creating', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token',
      LoginUrl: 'https://preview.my.salesforce.com'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const authError = Object.assign(new Error('Invalid session'), { errorCode: 'INVALID_SESSION_ID' });
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({ refreshAuth: jest.fn().mockRejectedValue(authError) } as any)
      .mockResolvedValue({ refreshAuth: jest.fn().mockResolvedValue(undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(storage.deleteMock).toHaveBeenCalledWith(record.orgId);
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
    expect(handle?.record).toBe(newRecord);
  });

  it('recovers: indeterminate then live on the next call reuses the same orgId with zero creates', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 5_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token',
      LoginUrl: 'https://preview.my.salesforce.com'
    }));
    mockedCreateOrg.mockResolvedValue(createOrgResult(baseRecord({ orgId: '00Dprv999999999AAA' })));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const authError = Object.assign(new Error('Service unavailable'), { errorCode: 'ERROR_HTTP_503' });
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({ refreshAuth: jest.fn().mockRejectedValue(authError) } as any)
      .mockResolvedValue({ refreshAuth: jest.fn().mockResolvedValue(undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const firstError = await manager.getOrCreatePreviewOrg().catch(err => err);
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(firstError).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(firstError.failureClass).toBe('http-error');

    const recoveredHandle = await manager.getOrCreatePreviewOrg();
    expect(recoveredHandle?.record.orgId).toBe(record.orgId);
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('classifies INVALID_SESSION_ID at the grace boundary and treats missing or invalid createdAt as old', async () => {
    const cases: Array<{ createdAt?: string; age: number; expected: string }> = [
      { createdAt: new Date(0).toISOString(), age: 10 * 60_000, expected: 'auth-rejected' },
      { createdAt: new Date(0).toISOString(), age: 10 * 60_000 - 1, expected: 'auth-rejected-young' },
      { age: 0, expected: 'auth-rejected' },
      { createdAt: 'not-a-date', age: 0, expected: 'auth-rejected' }
    ];
    jest.useFakeTimers();
    try {
      for (const item of cases) {
        (logger.info as jest.Mock).mockClear();
        jest.setSystemTime(item.age);
        const record = baseRecord({ createdAt: item.createdAt });
        const storage = createStorage([record]);
        const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
          Status: 'CREATED',
          AccessToken: 'FRESH-token'
        }));
        const authError = Object.assign(new Error('arbitrary message'), { errorCode: 'INVALID_SESSION_ID' });
        jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
        jest.spyOn(Connection, 'create').mockResolvedValue({
          refreshAuth: jest.fn().mockRejectedValue(authError)
        } as any);
        const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
        await manager.getExistingPreviewOrg().catch(() => undefined);
        const outcome = (logger.info as jest.Mock).mock.calls.find(
          ([message]) =>
            message === 'Preview org liveness indeterminate; keeping record' ||
            message === 'Preview org no longer available; deleting stale record'
        );
        expect(outcome?.[1]?.failureClass).toBe(item.expected);
        if (item.expected === 'auth-rejected') {
          expect(storage.deleteMock).toHaveBeenCalledWith(record.orgId);
        } else {
          expect(storage.deleteMock).not.toHaveBeenCalled();
        }
        jest.restoreAllMocks();
        mockedCreateOrg.mockReset();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('classifies a structured jsforce FetchError ECONNRESET as transport', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token'
    }));
    const transportError = Object.assign(new Error('socket reset'), {
      name: 'FetchError',
      code: 'ECONNRESET'
    });
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn().mockRejectedValue(transportError)
    } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('transport');
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('classifies API_DISABLED_FOR_ORG as an http-error, not expired', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token'
    }));
    const forbidden = Object.assign(new Error('Forbidden'), { errorCode: 'API_DISABLED_FOR_ORG' });
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn().mockRejectedValue(forbidden)
    } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('http-error');
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('probe timeout includes Connection.create and ignores its late rejection', async () => {
    jest.useFakeTimers();
    try {
      const record = baseRecord();
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH-token'
      }));
      let rejectConnection!: (error: Error) => void;
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectConnection = reject;
          }) as any
      );
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, undefined, 30_000);

      const result = manager.getOrCreatePreviewOrg().catch(error => error);
      await jest.advanceTimersByTimeAsync(30_000);
      const error = await result;
      expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
      expect(error.failureClass).toBe('timeout');
      expect(storage.deleteMock).not.toHaveBeenCalled();
      rejectConnection(new Error('late build failure'));
      await Promise.resolve();
      expect(storage.deleteMock).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('probe timeout includes refreshAuth and ignores a late rejection', async () => {
    jest.useFakeTimers();
    try {
      const record = baseRecord();
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH-token'
      }));
      let rejectRefresh!: (error: Error) => void;
      const refreshAuth = jest.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRefresh = reject;
          })
      );
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth } as any);
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, undefined, 30_000);

      const result = manager.getOrCreatePreviewOrg().catch(error => error);
      await jest.advanceTimersByTimeAsync(30_000);
      const error = await result;
      expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
      expect(error.failureClass).toBe('timeout');
      expect(storage.deleteMock).not.toHaveBeenCalled();
      expect(mockedCreateOrg).not.toHaveBeenCalled();

      rejectRefresh(new Error('late failure'));
      await Promise.resolve();
      expect(storage.deleteMock).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('buildConnection throwing an unknown error keeps the record and throws retryable', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    // Connection construction failures without structured liveness fields are
    // indeterminate and must not trigger replacement-org creation.
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'STALE-token',
      LoginUrl: 'https://stale.my.salesforce.com'
    }));

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    const buildErr = new Error('failed to build Connection');
    // First Connection.create (reuse candidate) throws; the create-path build then succeeds.
    jest
      .spyOn(Connection, 'create')
      .mockRejectedValueOnce(buildErr)
      .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);

    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('unknown');
    expect(isRetryablePreviewOrgError(error)).toBe(true);
  });

  it('logs classified outcomes without exposing token-bearing errors', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'STALE-token',
      LoginUrl: 'https://stale.my.salesforce.com'
    }));

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    // A library error whose message embeds the live token in an echoed auth URL.
    const leakyToken = '00Dxx000000000AAA!AQEAQABc.def-ghi_789';
    const buildErr = Object.assign(new Error(`Request failed: GET /id?access_token=${leakyToken}`), {
      errorCode: `ERROR_HTTP_${leakyToken}`
    });
    jest
      .spyOn(Connection, 'create')
      .mockRejectedValueOnce(buildErr)
      .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const error = await manager.getOrCreatePreviewOrg().catch(err => err);
    expect(error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(error.failureClass).toBe('http-error');
    // A code that isn't a clean server code (here it embeds the token) is dropped.
    expect(error.errorCode).toBeUndefined();
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();

    const outcomeCalls = (logger.info as jest.Mock).mock.calls.filter(([msg]) =>
      [
        'Preview org liveness indeterminate; keeping record',
        'Preview-org token could not authenticate; dropping stale record',
        'Preview org no longer available; deleting stale record'
      ].includes(msg)
    );
    expect(outcomeCalls).toHaveLength(1);
    expect(outcomeCalls[0][0]).toBe('Preview org liveness indeterminate; keeping record');
    expect(outcomeCalls[0][1]).toEqual(expect.objectContaining({ failureClass: 'http-error' }));
    expect(JSON.stringify(outcomeCalls)).not.toContain(leakyToken);
  });

  it('logs expired-auth and Tooling-deletion outcomes without exposing token-bearing errors or codes', async () => {
    const token = '00Dxx000000000AAA!AQEAQABc.def-ghi_789';

    for (const scenario of ['expired-auth', 'tooling-error'] as const) {
      jest.restoreAllMocks();
      mockedCreateOrg.mockReset();
      (logger.info as jest.Mock).mockClear();
      const record = baseRecord({ createdAt: new Date(Date.now() - 11 * 60_000).toISOString() });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA', async () =>
        scenario === 'tooling-error'
          ? { Status: 'FAILED', ErrorCode: `FAILED_${token}` }
          : { Status: 'CREATED', AccessToken: 'FRESH-token' }
      );
      const createdRecord = baseRecord({ orgId: '00Dprv999999999AAA' });
      mockedCreateOrg.mockResolvedValue(createOrgResult(createdRecord));
      // Mock core for BOTH scenarios: the create path builds a Connection too, and
      // a real AuthInfo.create reads ~/.sfdx (absent on CI runners).
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({
        refreshAuth:
          scenario === 'expired-auth'
            ? jest
                .fn()
                .mockRejectedValue(Object.assign(new Error(`expired ${token}`), { errorCode: 'INVALID_SESSION_ID' }))
            : jest.fn(async () => undefined)
      } as any);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await manager.getOrCreatePreviewOrg();

      const outcomeCalls = (logger.info as jest.Mock).mock.calls.filter(([message]) =>
        [
          'Preview-org token could not authenticate; dropping stale record',
          'Preview org no longer available; deleting stale record'
        ].includes(message)
      );
      expect(outcomeCalls.map(([message]) => message)).toEqual(
        scenario === 'expired-auth'
          ? [
              'Preview-org token could not authenticate; dropping stale record',
              'Preview org no longer available; deleting stale record'
            ]
          : ['Preview org no longer available; deleting stale record']
      );
      expect(JSON.stringify(outcomeCalls)).not.toContain(token);
      expect(storage.deleteMock).toHaveBeenCalledWith(record.orgId);
      expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
    }
    jest.restoreAllMocks();
    mockedCreateOrg.mockReset();
  });

  it('builds the preview Connection in memory and NEVER persists to an auth store', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token-999',
      LoginUrl: 'https://fresh.my.salesforce.com'
    }));

    // Host-agnostic build: the runtime must not assume a writable global
    // ~/.sfdx exists, so it injects the token in memory via update() and never
    // calls AuthInfo.save(). A save() here would be a regression (it would
    // write to the global auth store and race across tenants on a server host).
    const update = jest.fn();
    const saveMock = jest.fn(async () => undefined);
    const authInfoSpy = jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update, save: saveMock } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(record);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    // Synthetic opaque username (NEVER the token) routes @salesforce/core down
    // its no-persist branch; the real token is injected via update(), not via a
    // username/accessTokenOptions that would trigger a persisting userinfo call.
    expect(authInfoSpy).toHaveBeenCalledTimes(1);
    expect(authInfoSpy).toHaveBeenCalledWith({ username: '00Dprv000000000AAA!preview' });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'FRESH-token-999' }));
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('EXPIRED on retrieve → deletes the stale record and creates a fresh org', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({ Status: 'EXPIRED' }));

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000000AAA');
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('404 (NOT_FOUND) on retrieve → treated as expired → delete + recreate', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const notFound = Object.assign(new Error('entity NOT_FOUND'), { errorCode: 'NOT_FOUND' });
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw notFound;
    });

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000000AAA');
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('transient transport error with a "not found" MESSAGE (no structured code) propagates — never deletes a live org', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    // Node DNS failure: the message contains "ENOTFOUND"/"not found" wording but
    // carries NO structured errorCode/httpCode. It must NOT be misclassified as a
    // gone org (which would destructively delete + recreate a still-live org).
    const dnsError = new Error('getaddrinfo ENOTFOUND host not found');
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw dnsError;
    });
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await expect(manager.getOrCreatePreviewOrg()).rejects.toBe(dnsError);
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('permanent FAILED on retrieve → treated as expired → delete + recreate (no stale-token reuse)', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    // A previously-CREATED record the server flipped to a terminal, non-temporary
    // FAILED. The org is unusable → delete + recreate.
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'FAILED',
      ErrorCode: 'SOME_PERMANENT_FAILURE'
    }));

    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000000AAA');
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('TEMPORARILY_UNAVAILABLE on retrieve → rethrown WITHOUT recreate or delete', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'FAILED',
      ErrorCode: 'TEMPORARILY_UNAVAILABLE'
    }));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await expect(manager.getOrCreatePreviewOrg()).rejects.toThrow(/temporarily unavailable/i);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('getExistingPreviewOrg itself rethrows TEMPORARILY_UNAVAILABLE rather than returning undefined', async () => {
    // Pins the contract directly on getExistingPreviewOrg (not just through
    // getOrCreatePreviewOrg): a future refactor that swallows this error and
    // returns `{ handle: undefined }` would silently let the caller recreate
    // the org even though the server said "wait" — this test fails loudly if
    // that ever happens, independent of getOrCreatePreviewOrg's own behavior.
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'FAILED',
      ErrorCode: 'TEMPORARILY_UNAVAILABLE'
    }));

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await expect(manager.getExistingPreviewOrg()).rejects.toThrow(/temporarily unavailable/i);
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('young-org missing token is retryable and keeps the record (token may not be minted yet)', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 5_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: null
    }));
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const err = await manager.getOrCreatePreviewOrg().catch(e => e);
    expect(err).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(isRetryablePreviewOrgError(err)).toBe(true);
    expect(err.failureClass).toBe('missing-token-young');
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('old-org missing token is expired: deletes and recreates, logged as missing-token', async () => {
    const record = baseRecord({ createdAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: null
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg();
    expect(handle?.record).toBe(newRecord);
    expect(storage.deleteMock).toHaveBeenCalledWith(record.orgId);
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
    const deletion = (logger.info as jest.Mock).mock.calls.find(
      ([m]) => m === 'Preview org no longer available; deleting stale record'
    );
    expect(deletion?.[1]).toEqual(expect.objectContaining({ failureClass: 'missing-token' }));
  });

  it.each([
    ['EXPIRED status', async () => ({ Status: 'EXPIRED' }), 'expired'],
    ['terminal FAILED', async () => ({ Status: 'FAILED', ErrorCode: 'ORG_CREATION_FAILED' }), 'failed'],
    [
      '404 NOT_FOUND',
      async () => {
        throw Object.assign(new Error('gone'), { errorCode: 'NOT_FOUND' });
      },
      'not-found'
    ]
  ])('Tooling %s logs a distinct failureClass (%s) on deletion', async (_name, retrieveImpl, expected) => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', retrieveImpl as any);
    mockedCreateOrg.mockResolvedValue(createOrgResult(baseRecord({ orgId: '00Dprv999999999AAA' })));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await manager.getOrCreatePreviewOrg();
    const deletion = (logger.info as jest.Mock).mock.calls.find(
      ([m]) => m === 'Preview org no longer available; deleting stale record'
    );
    expect(deletion?.[1]).toEqual(expect.objectContaining({ failureClass: expected }));
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['socket reset', Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } })],
    ['ECONNRESET', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ['HTTP 503', Object.assign(new Error('Service Unavailable'), { errorCode: 'ERROR_HTTP_503' })],
    ['DNS', Object.assign(new Error('The org cannot be found'), { name: 'DomainNotFoundError' })],
    // A 5xx with a structured Salesforce body keeps the server's own code.
    [
      'HTTP 500 UNKNOWN_EXCEPTION',
      Object.assign(new Error('An unexpected error occurred'), { errorCode: 'UNKNOWN_EXCEPTION' })
    ],
    ['HTTP 503 SERVER_UNAVAILABLE', Object.assign(new Error('Server unavailable'), { errorCode: 'SERVER_UNAVAILABLE' })]
  ])('transient Tooling retrieve failure (%s) keeps the record and is retryable', async (_name, toolingError) => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw toolingError;
    });
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const err = await manager.getOrCreatePreviewOrg().catch(e => e);
    expect(err).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(isRetryablePreviewOrgError(err)).toBe(true);
    expect(err.failureClass).toBe('tooling-unavailable');
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('source-session rejection on Tooling retrieve stays non-retryable and never deletes or creates', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const authErr = Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' });
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw authErr;
    });
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const err = await manager.getOrCreatePreviewOrg().catch(e => e);
    expect(err).toBe(authErr);
    expect(isRetryablePreviewOrgError(err)).toBe(false);
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('recreateIfUnverified: still-indeterminate org is replaced (one delete, one create)', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'fresh-token'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({
        refreshAuth: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { errorCode: 'ERROR_HTTP_503' }))
      } as any)
      .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg(undefined, undefined, { recreateIfUnverified: true });
    expect(handle?.record).toBe(newRecord);
    expect(storage.deleteMock).toHaveBeenCalledTimes(1);
    expect(storage.deleteMock).toHaveBeenCalledWith(record.orgId);
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
    expect((logger.info as jest.Mock).mock.calls.map(([m]) => m)).toContain(
      'Preview org still unverified after retry; replaced it'
    );
    // The old record is dropped only after the replacement exists.
    expect(storage.deleteMock.mock.invocationCallOrder[0]).toBeGreaterThan(mockedCreateOrg.mock.invocationCallOrder[0]);
  });

  it('recreateIfUnverified still creates when deleting the unverified record fails', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    storage.deleteMock.mockRejectedValue(new Error('disk full'));
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'fresh-token'
    }));
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({
        refreshAuth: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { errorCode: 'ERROR_HTTP_503' }))
      } as any)
      .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg(undefined, undefined, { recreateIfUnverified: true });
    expect(handle?.record).toBe(newRecord);
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to delete unverified preview org record'));
  });

  it('recreateIfUnverified reuses a later live candidate instead of creating', async () => {
    const first = baseRecord();
    const second = baseRecord({ orgId: '00Dprv222222222AAA', recordId: 'a00rec2' });
    const storage = createStorage([first, second]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'fresh-token'
    }));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest
      .spyOn(Connection, 'create')
      .mockResolvedValueOnce({
        refreshAuth: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { errorCode: 'ERROR_HTTP_503' }))
      } as any)
      .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    const handle = await manager.getOrCreatePreviewOrg(undefined, undefined, { recreateIfUnverified: true });
    expect(handle?.record).toBe(second);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    // Reuse path never deletes the unverified candidate (it may still be live).
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('without recreateIfUnverified, an unverified first candidate stops traversal (no create, no delete)', async () => {
    const first = baseRecord();
    const second = baseRecord({ orgId: '00Dprv222222222AAA', recordId: 'a00rec2' });
    const storage = createStorage([first, second]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'fresh-token'
    }));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { errorCode: 'ERROR_HTTP_503' }))
    } as any);
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await expect(manager.getOrCreatePreviewOrg()).rejects.toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(Connection.create).toHaveBeenCalledTimes(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('errorCode carries only server codes; the local class is on failureClass', async () => {
    // Probe failure: the server's code passes through, the class is separate.
    const record = baseRecord({ createdAt: new Date(Date.now() - 60_000).toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH-token'
    }));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { errorCode: 'ERROR_HTTP_503' }))
    } as any);
    const probeErr = await new OrgManager(storage, async () => conn, createUiService(), logger)
      .getOrCreatePreviewOrg()
      .catch(e => e);
    expect(probeErr.failureClass).toBe('http-error');
    expect(probeErr.errorCode).toBe('ERROR_HTTP_503');

    // Transport failures have no server code, so errorCode stays unset.
    const { conn: conn2 } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    });
    const toolingErr = await new OrgManager(createStorage([baseRecord()]), async () => conn2, createUiService(), logger)
      .getOrCreatePreviewOrg()
      .catch(e => e);
    // ECONNRESET is a local transport code, not a server one.
    expect(toolingErr.failureClass).toBe('tooling-unavailable');
    expect(toolingErr.errorCode).toBeUndefined();

    const { conn: conn3 } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
    });
    const socketErr = await new OrgManager(createStorage([baseRecord()]), async () => conn3, createUiService(), logger)
      .getOrCreatePreviewOrg()
      .catch(e => e);
    expect(socketErr.failureClass).toBe('tooling-unavailable');
    expect(socketErr.errorCode).toBeUndefined();
  });

  it('new outcome logs never contain the token', async () => {
    const token = '00Dxx000000000AAA!AQEAQABc.def-ghi_789';
    const record = baseRecord({ createdAt: new Date().toISOString() });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw Object.assign(new Error(`reset ${token}`), { code: 'ECONNRESET' });
    });
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await manager.getOrCreatePreviewOrg().catch(() => undefined);

    const young = createStorage([record]);
    const { conn: conn2 } = createSourceConnection('00Dsrc000000000AAA', async () => ({
      Status: 'CREATED',
      AccessToken: null,
      ErrorCode: `X_${token}`
    }));
    await new OrgManager(young, async () => conn2, createUiService(), logger)
      .getOrCreatePreviewOrg()
      .catch(() => undefined);

    const all = JSON.stringify([
      (logger.info as jest.Mock).mock.calls,
      (logger.warn as jest.Mock).mock.calls,
      (logger.debug as jest.Mock).mock.calls
    ]);
    expect(all).toContain('tooling-unavailable');
    expect(all).toContain('missing-token-young');
    expect(all).not.toContain(token);
  });

  it('recreateIfUnverified does NOT recreate on a transient Tooling failure (needs the same source org)', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => {
      throw Object.assign(new Error('Service Unavailable'), { errorCode: 'ERROR_HTTP_503' });
    });
    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await expect(
      manager.getOrCreatePreviewOrg(undefined, undefined, { recreateIfUnverified: true })
    ).rejects.toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect(storage.deleteMock).not.toHaveBeenCalled();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('creates a new preview org when none exists', async () => {
    const storage = createStorage([]);
    const { conn } = createSourceConnection();
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });

    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    // Spy on the injected connection provider so we can prove the create path
    // reuses the connection getExistingPreviewOrg already fetched, rather than
    // paying for a second getSourceConnection() call.
    const getSourceConnection = jest.fn(async () => conn);
    const manager = new OrgManager(storage, getSourceConnection, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(newRecord);
    // createOrg receives the SAME connection instance, threaded through from the
    // reuse pre-check — not a freshly fetched one.
    expect(mockedCreateOrg).toHaveBeenCalledWith(conn, storage, expect.anything(), undefined);
    // Fetched exactly once across the whole reuse-then-create flow.
    expect(getSourceConnection).toHaveBeenCalledTimes(1);
  });

  it('throws (never re-leaks the token) when the orgId is not 00D-shaped', async () => {
    const storage = createStorage([]);
    const { conn } = createSourceConnection();
    // A malformed orgId would make the synthetic username fail the opaque guard;
    // rather than silently falling back to token-as-username (which persists to
    // disk), buildConnection must throw.
    const badRecord = baseRecord({ orgId: 'NOT-AN-ORG-ID' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(badRecord, 'SECRET-token'));
    const authInfoSpy = jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

    await expect(manager.getOrCreatePreviewOrg()).rejects.toThrow(/not a valid 00D-prefixed id/);
    // The token was NEVER handed to AuthInfo.create (no silent leak path).
    expect(authInfoSpy).not.toHaveBeenCalled();
  });

  it('filters candidates by sourceOrgId — only matching records are probed', async () => {
    const matching = baseRecord({ orgId: '00Dprv000000001AAA', sourceOrgId: '00Dsrc_CURRENT' });
    const otherSource = baseRecord({ orgId: '00Dprv000000002AAA', sourceOrgId: '00Dsrc_OTHER' });
    const storage = createStorage([otherSource, matching]);
    const { conn, retrieve } = createSourceConnection('00Dsrc_CURRENT', async () => ({
      Status: 'CREATED',
      AccessToken: 'FRESH'
    }));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(matching);
    // Only the matching candidate's recordId is retrieved; the other-source one is filtered out.
    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(retrieve).toHaveBeenCalledWith('a00rec000000000AAA');
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('skips advisory-expired records before any Tooling roundtrip', async () => {
    const expiredDate = new Date();
    expiredDate.setDate(expiredDate.getDate() - 1);
    const expired = baseRecord({ orgId: '00Dprv000000001AAA', expiresAt: expiredDate.toISOString() });
    const storage = createStorage([expired]);
    const { conn, retrieve } = createSourceConnection();
    const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });
    mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(newRecord);
    // Advisory expiry short-circuits the Tooling probe entirely.
    expect(retrieve).not.toHaveBeenCalled();
    expect(mockedCreateOrg).toHaveBeenCalled();
  });

  it('marks preview org dirty when matching record exists', async () => {
    const record = baseRecord({ isDeploymentDone: true, isPermsetAssignmentDone: true, isSeedDone: true });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection();

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await manager.markPreviewOrgDirty();

    expect(storage.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: record.orgId,
        isDeploymentDone: false,
        isPermsetAssignmentDone: false,
        isSeedDone: false
      })
    );
  });

  it('deleteAllPreviewOrgs deletes records matching the source org', async () => {
    const matching = baseRecord({ orgId: '00Dprv000000001AAA' });
    const otherSource = baseRecord({ orgId: '00Dprv000000002AAA', sourceOrgId: '00Dsrc999999999AAA' });
    const storage = createStorage([matching, otherSource]);
    const { conn } = createSourceConnection('00Dsrc000000000AAA');

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    // Returns the count of matching orgs torn down (only the same-source one)
    // plus the resolved source org id, so a host can attribute the teardown.
    await expect(manager.deleteAllPreviewOrgs()).resolves.toEqual({
      count: 1,
      sourceOrgId: '00Dsrc000000000AAA'
    });

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000001AAA');
    expect(storage.deleteMock).not.toHaveBeenCalledWith('00Dprv000000002AAA');
  });

  it('deleteAllPreviewOrgs counts only successful deletes, not matched records', async () => {
    // Two orgs match the source org, but one delete fails and is swallowed. The
    // returned count must be 1 (the delete that actually happened), not 2 — else
    // the host emits preview.orgInvalidated reporting a teardown that half failed,
    // and in the all-fail case would fire for an org still reusable.
    const first = baseRecord({ orgId: '00Dprv000000001AAA' });
    const second = baseRecord({ orgId: '00Dprv000000002AAA' });
    const storage = createStorage([first, second]);
    storage.deleteMock.mockImplementation(async (orgId: string) => {
      if (orgId === '00Dprv000000002AAA') {
        throw new Error('storage delete failed');
      }
    });
    const { conn } = createSourceConnection('00Dsrc000000000AAA');

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await expect(manager.deleteAllPreviewOrgs()).resolves.toEqual({
      count: 1,
      sourceOrgId: '00Dsrc000000000AAA'
    });
    // Both deletes were attempted; the failing one was swallowed, not rethrown.
    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000001AAA');
    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000002AAA');
  });

  it('deleteAllPreviewOrgs exits when no preview orgs found', async () => {
    const storage = createStorage([]);
    const { conn } = createSourceConnection();

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    // count 0 (nothing torn down) so a caller can tell no reusable org was
    // invalidated; sourceOrgId still resolved so the caller could attribute it.
    await expect(manager.deleteAllPreviewOrgs()).resolves.toEqual({
      count: 0,
      sourceOrgId: '00Dsrc000000000AAA'
    });
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('deleteAllPreviewOrgs returns count 0 and no sourceOrgId when the source org cannot be resolved', async () => {
    const storage = createStorage([baseRecord({ orgId: '00Dprv000000001AAA' })]);
    const { conn } = createSourceConnection(NO_ORG_ID);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    // No source org id → nothing to key the delete on; the return omits it.
    await expect(manager.deleteAllPreviewOrgs()).resolves.toEqual({ count: 0 });
    expect(storage.deleteMock).not.toHaveBeenCalled();
  });

  it('markPreviewOrgDirty exits when no matching preview org exists', async () => {
    const storage = createStorage([]);
    const { conn } = createSourceConnection();

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await expect(manager.markPreviewOrgDirty()).resolves.toBeUndefined();
    expect(storage.saveMock).not.toHaveBeenCalled();
  });

  it('returns undefined when source connection has no orgId', async () => {
    const storage = createStorage([]);
    const { conn } = createSourceConnection(NO_ORG_ID);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();
    expect(handle).toBeUndefined();
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  describe('stage-plan onResolved callback', () => {
    it('fires onResolved with isReuse=true and the resolved record on the reuse path', async () => {
      const record = baseRecord({ isDeploymentDone: true });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH',
        LoginUrl: 'https://fresh.my.salesforce.com'
      }));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      const onResolved = jest.fn();
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await manager.getOrCreatePreviewOrg(onResolved);

      expect(onResolved).toHaveBeenCalledTimes(1);
      expect(onResolved).toHaveBeenCalledWith({ isReuse: true, record });
    });

    it('fires onResolved with isReuse=false and no record BEFORE creating a new org', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection();
      const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });
      mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

      const callOrder: string[] = [];
      const onResolved = jest.fn(() => callOrder.push('onResolved'));
      mockedCreateOrg.mockImplementation(async () => {
        callOrder.push('createOrg');
        return createOrgResult(newRecord);
      });

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await manager.getOrCreatePreviewOrg(onResolved);

      expect(onResolved).toHaveBeenCalledWith({ isReuse: false, record: undefined });
      // Anti-hang: the org stage must be emitted before the heavy create work.
      expect(callOrder).toEqual(['onResolved', 'createOrg']);
    });

    it('works without an onResolved callback (back-compat)', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection();
      const newRecord = baseRecord({ orgId: '00Dprv999999999AAA' });
      mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({} as any);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await expect(manager.getOrCreatePreviewOrg()).resolves.toBeDefined();
    });
  });

  describe('onSourceOrgResolved callback (source-org capture for pre-org-failure triage)', () => {
    it('fires with the resolved source org id BEFORE creating a new org, so a create failure still has it', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const callOrder: string[] = [];
      const onSourceOrgResolved = jest.fn(() => callOrder.push('onSourceOrgResolved'));
      // Create fails: the callback must already have fired, so the source org id
      // is captured despite there being no preview-org record.
      mockedCreateOrg.mockImplementation(async () => {
        callOrder.push('createOrg');
        throw new Error('creation rejected');
      });

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await expect(manager.getOrCreatePreviewOrg(undefined, onSourceOrgResolved)).rejects.toThrow(/creation rejected/);

      expect(onSourceOrgResolved).toHaveBeenCalledWith('00Dsrc000000000AAA');
      expect(callOrder).toEqual(['onSourceOrgResolved', 'createOrg']);
    });

    it('fires with the resolved source org id on the reuse path', async () => {
      const record = baseRecord({ isDeploymentDone: true });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH',
        LoginUrl: 'https://fresh.my.salesforce.com'
      }));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      const onSourceOrgResolved = jest.fn();
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await manager.getOrCreatePreviewOrg(undefined, onSourceOrgResolved);

      expect(onSourceOrgResolved).toHaveBeenCalledWith('00Dsrc000000000AAA');
    });

    it('does NOT fire when the source org id cannot be resolved', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection(NO_ORG_ID);

      const onSourceOrgResolved = jest.fn();
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      await manager.getOrCreatePreviewOrg(undefined, onSourceOrgResolved);

      expect(onSourceOrgResolved).not.toHaveBeenCalled();
    });
  });

  describe('projectId isolation', () => {
    it('getOrCreatePreviewOrg reuses record only when BOTH sourceOrgId AND projectId match', async () => {
      const matchingRecord = baseRecord({
        orgId: '00Dprv000000001AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-A'
      });
      const wrongProject = baseRecord({
        orgId: '00Dprv000000002AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-B'
      });
      const storage = createStorage([wrongProject, matchingRecord]);
      const { conn, retrieve } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH-token',
        LoginUrl: 'https://fresh.my.salesforce.com'
      }));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');
      const handle = await manager.getOrCreatePreviewOrg();

      expect(handle?.record).toBe(matchingRecord);
      expect(retrieve).toHaveBeenCalledTimes(1);
      expect(retrieve).toHaveBeenCalledWith(matchingRecord.recordId);
      expect(mockedCreateOrg).not.toHaveBeenCalled();
    });

    it('getOrCreatePreviewOrg creates new org when sourceOrgId matches but projectId does NOT', async () => {
      const wrongProject = baseRecord({
        orgId: '00Dprv000000001AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-B'
      });
      const storage = createStorage([wrongProject]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', projectId: 'proj-A' });
      mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');
      const handle = await manager.getOrCreatePreviewOrg();

      expect(mockedCreateOrg).toHaveBeenCalled();
      expect(handle?.record).toBe(newRecord);
    });

    it('getOrCreatePreviewOrg with projectId=undefined reuses legacy undefined-projectId record', async () => {
      const legacyRecord = baseRecord({ orgId: '00Dprv000000001AAA', sourceOrgId: '00Dsrc000000000AAA' });
      // No projectId on record — it's undefined
      const storage = createStorage([legacyRecord]);
      const { conn, retrieve } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH-token',
        LoginUrl: 'https://fresh.my.salesforce.com'
      }));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      // No projectId passed — undefined === undefined
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      const handle = await manager.getOrCreatePreviewOrg();

      expect(handle?.record).toBe(legacyRecord);
      expect(retrieve).toHaveBeenCalledTimes(1);
      expect(mockedCreateOrg).not.toHaveBeenCalled();
    });

    it('getOrCreatePreviewOrg with real projectId does NOT reuse a legacy undefined-projectId record', async () => {
      const legacyRecord = baseRecord({ orgId: '00Dprv000000001AAA', sourceOrgId: '00Dsrc000000000AAA' });
      const storage = createStorage([legacyRecord]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', projectId: 'proj-A' });
      mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');
      const handle = await manager.getOrCreatePreviewOrg();

      expect(mockedCreateOrg).toHaveBeenCalled();
      expect(handle?.record).toBe(newRecord);
    });

    it('markPreviewOrgDirty scoped by (sourceOrgId, projectId)', async () => {
      const matching = baseRecord({
        orgId: '00Dprv000000001AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-A',
        isDeploymentDone: true
      });
      const wrongProject = baseRecord({
        orgId: '00Dprv000000002AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-B',
        isDeploymentDone: true
      });
      const storage = createStorage([matching, wrongProject]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');
      await manager.markPreviewOrgDirty();

      expect(storage.saveMock).toHaveBeenCalledTimes(1);
      expect(storage.saveMock).toHaveBeenCalledWith(
        expect.objectContaining({ orgId: '00Dprv000000001AAA', isDeploymentDone: false })
      );
    });

    it('deleteAllPreviewOrgs scoped by (sourceOrgId, projectId)', async () => {
      const matching = baseRecord({
        orgId: '00Dprv000000001AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-A'
      });
      const wrongProject = baseRecord({
        orgId: '00Dprv000000002AAA',
        sourceOrgId: '00Dsrc000000000AAA',
        projectId: 'proj-B'
      });
      const storage = createStorage([matching, wrongProject]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');
      await manager.deleteAllPreviewOrgs();

      expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000001AAA');
      expect(storage.deleteMock).not.toHaveBeenCalledWith('00Dprv000000002AAA');
    });

    it('createOrg called with projectId when OrgManager has one', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const newRecord = baseRecord({ orgId: '00Dprv999999999AAA', projectId: 'proj-A' });
      mockedCreateOrg.mockResolvedValue(createOrgResult(newRecord));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');
      await manager.getOrCreatePreviewOrg();

      expect(mockedCreateOrg).toHaveBeenCalledWith(conn, storage, expect.anything(), 'proj-A');
    });
  });

  describe('hasValidPreviewOrg', () => {
    const future = () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      return d.toISOString();
    };
    const past = () => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return d.toISOString();
    };

    it('returns true when a non-expired record matches the source org and project', async () => {
      const record = baseRecord({ sourceOrgId: '00Dsrc000000000AAA', projectId: 'proj-A', expiresAt: future() });
      const storage = createStorage([record]);
      const { conn, retrieve } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(true);
      // No Tooling round-trip: the query is expiry-only and network-free.
      expect(retrieve).not.toHaveBeenCalled();
    });

    it('returns false when the only matching record is clock-expired', async () => {
      const record = baseRecord({ sourceOrgId: '00Dsrc000000000AAA', projectId: 'proj-A', expiresAt: past() });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(false);
    });

    it('returns false when a fresh record belongs to a different project', async () => {
      const record = baseRecord({ sourceOrgId: '00Dsrc000000000AAA', projectId: 'proj-B', expiresAt: future() });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(false);
    });

    it('returns false when a fresh record belongs to a different source org', async () => {
      const record = baseRecord({ sourceOrgId: '00Dsrc999999999AAA', projectId: 'proj-A', expiresAt: future() });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(false);
    });

    it('returns false when storage has no records', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(false);
    });

    it('returns false when the source connection has no orgId', async () => {
      const record = baseRecord({ sourceOrgId: '00Dsrc000000000AAA', projectId: 'proj-A', expiresAt: future() });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection(NO_ORG_ID);

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(false);
    });

    it('treats a record with no expiresAt as reusable', async () => {
      const record = baseRecord({ sourceOrgId: '00Dsrc000000000AAA', projectId: 'proj-A' });
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');

      const manager = new OrgManager(storage, async () => conn, createUiService(), logger, 'proj-A');

      await expect(manager.hasValidPreviewOrg()).resolves.toBe(true);
    });
  });
});
