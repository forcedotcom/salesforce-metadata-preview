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
    withProgress: jest.fn(async <T>(_title: string, cb: () => Promise<T>): Promise<T> =>
      cb()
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

  it('reuse with a DEAD token (12-24h window): probe fails → deletes stale record + recreates', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    // Org still alive server-side (CREATED) but the once-minted token is past its
    // ~12h TTL — retrieve() returns the same expired token (no server refresh yet).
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
        throw new Error('expired');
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

  it('buildConnection throwing while building the reuse Connection → deletes stale record + recreates', async () => {
    const record = baseRecord();
    const storage = createStorage([record]);
    // retrieve() returns a CREATED record with a stale token; building the reuse
    // Connection blows up (e.g. @salesforce/core's version probe in
    // Connection.create rejects). The reuse loop must treat this as expired
    // (recreate), NOT surface the raw error.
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
    const handle = await manager.getOrCreatePreviewOrg();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000000AAA');
    expect(mockedCreateOrg).toHaveBeenCalled();
    expect(handle?.record).toBe(newRecord);
  });

  it('scrubs a token-bearing build-error message before logging it', async () => {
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
    const leakyToken = '00Dxx0000001gPa!AQEAQABc.def-ghi_789';
    const buildErr = new Error(`Request failed: GET /id?access_token=${leakyToken}`);
    jest
      .spyOn(Connection, 'create')
      .mockRejectedValueOnce(buildErr)
      .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined) } as any);

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await manager.getOrCreatePreviewOrg();

    // The "could not authenticate; dropping stale record" line must carry a
    // redacted reason, never the raw token.
    const infoCall = (logger.info as jest.Mock).mock.calls.find(
      ([msg]) => msg === 'Preview-org token could not authenticate; dropping stale record'
    );
    expect(infoCall).toBeDefined();
    const reason = infoCall?.[1]?.reason as string;
    expect(reason).toContain('access_token=REDACTED');
    expect(reason).not.toContain(leakyToken);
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
    const record = baseRecord({ isDeploymentDone: true });
    const storage = createStorage([record]);
    const { conn } = createSourceConnection();

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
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
    const { conn } = createSourceConnection('00Dsrc000000000AAA');

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await manager.deleteAllPreviewOrgs();

    expect(storage.deleteMock).toHaveBeenCalledWith('00Dprv000000001AAA');
    expect(storage.deleteMock).not.toHaveBeenCalledWith('00Dprv000000002AAA');
  });

  it('deleteAllPreviewOrgs exits when no preview orgs found', async () => {
    const storage = createStorage([]);
    const { conn } = createSourceConnection();

    const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
    await expect(manager.deleteAllPreviewOrgs()).resolves.toBeUndefined();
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

  describe('writeToPreviewOrg', () => {
    /**
     * Stand up a live preview org whose Connection's `sobject(type).create` and
     * `sobject(type).upsert` are driven by `writeImpl`, so tests control DML
     * outcomes. Reuses the same refresh-on-fetch reuse path as the rest of the
     * suite (CREATED + fresh token → Connection.create → refreshAuth liveness
     * probe passes).
     *
     * `query` resolves the ids named in `existingByType` (default: none, so the
     * write path picks `insert`); a non-empty entry makes it pick `upsert` and
     * supplies the Ids reused as the upsert match key. `writeImpl` receives the
     * chunk, the current object type, and the operation ('insert' | 'upsert') so
     * tests can assert per-operation behavior. `create`/`upsert`/`query` are
     * shared across object types; `sobject.mock.calls` records the type per call
     * so tests can assert write order across multiple types.
     */
    const setupLiveOrg = (
      writeImpl: (records: unknown, type: string, operation: 'insert' | 'upsert') => Promise<unknown>
    ) => {
      const record = baseRecord();
      const storage = createStorage([record]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA', async () => ({
        Status: 'CREATED',
        AccessToken: 'FRESH-token',
        LoginUrl: 'https://fresh.my.salesforce.com'
      }));
      // Track the type of the current sobject(type) call so create/upsert can
      // resolve the right per-type behavior even though the fns are shared.
      let currentType = '';
      const create = jest.fn((records: unknown) => writeImpl(records, currentType, 'insert'));
      const upsert = jest.fn((records: unknown, _extIdField: unknown) => writeImpl(records, currentType, 'upsert'));
      const sobject = jest.fn((type: string) => {
        currentType = type;
        return { create, upsert };
      });
      // The write path never queries the org; a query() is provided only so a
      // stray call would be observable rather than crashing.
      const query = jest.fn(async () => ({ records: [] }));
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest
        .spyOn(Connection, 'create')
        .mockResolvedValue({ refreshAuth: jest.fn(async () => undefined), sobject, query } as any);
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);
      return { manager, create, upsert, sobject, query };
    };

    const ok = (id: string) => ({ success: true, id, errors: [] });
    const fail = (errorCode: string, message: string) => ({ success: false, errors: [{ errorCode, message }] });

    it('returns the live orgId alongside the per-type record results', async () => {
      const { manager } = setupLiveOrg(async records => (records as unknown[]).map((_, i) => ok(`00${i}`)));

      const result = await manager.writeToPreviewOrg({ Account: [{ Name: 'Acme' }] });

      // orgId comes from the resolved live-org record (baseRecord's orgId).
      expect(result.orgId).toBe('00Dprv000000000AAA');
      expect(result.records).toEqual({ Account: [{ success: true, id: '000' }] });
    });

    it('inserts Id-less records (create, not upsert) and never queries the org', async () => {
      const { manager, sobject, create, upsert, query } = setupLiveOrg(async records =>
        (records as unknown[]).map((_, i) => ok(`00${i}`))
      );

      const { records } = await manager.writeToPreviewOrg({ Account: [{ Name: 'Acme' }, { Name: 'Globex' }] });

      // Records carry no Id → insert path (create, not upsert). sobject() is
      // invoked once, for the write; the org is never queried.
      expect(sobject.mock.calls.map(c => c[0])).toEqual(['Account']);
      expect(create).toHaveBeenCalledTimes(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
      expect(records).toEqual({
        Account: [
          { success: true, id: '000' },
          { success: true, id: '001' }
        ]
      });
    });

    it('upserts (keyed on Id) the records that carry an Id', async () => {
      const { manager, create, upsert, query } = setupLiveOrg(async records =>
        (records as unknown[]).map((_, i) => ok(`n${i}`))
      );

      await manager.writeToPreviewOrg({ Account: [{ Id: '001OLD1', Name: 'Fresh' }] });

      // Record carries an Id → upsert (never insert), keyed on Id. The org is
      // never queried to make this decision.
      expect(query).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0][0]).toEqual([{ Id: '001OLD1', Name: 'Fresh' }]);
      expect(upsert.mock.calls[0][1]).toBe('Id');
    });

    it('partitions a mixed batch: Id-bearing records upsert, Id-less records insert', async () => {
      const { manager, create, upsert } = setupLiveOrg(async records =>
        (records as unknown[]).map((_, i) => ok(`n${i}`))
      );

      const { records } = await manager.writeToPreviewOrg({
        Account: [{ Id: '001OLD1', Name: 'A' }, { Name: 'B' }, { Id: '001OLD2', Name: 'C' }]
      });

      // Id-bearing records go to upsert; Id-less to insert.
      expect(upsert.mock.calls[0][0]).toEqual([
        { Id: '001OLD1', Name: 'A' },
        { Id: '001OLD2', Name: 'C' }
      ]);
      expect(create.mock.calls[0][0]).toEqual([{ Name: 'B' }]);
      // Outcomes are stitched back into the original input order.
      expect(records.Account).toHaveLength(3);
    });

    it('treats a blank/whitespace Id as insert (not upsert)', async () => {
      const { manager, create, upsert } = setupLiveOrg(async records => (records as unknown[]).map(() => ok('n0')));

      await manager.writeToPreviewOrg({ Account: [{ Id: '   ', Name: 'A' }] });

      expect(create).toHaveBeenCalledTimes(1);
      expect(upsert).not.toHaveBeenCalled();
    });

    it('does not mutate the caller-supplied records', async () => {
      const { manager } = setupLiveOrg(async records => (records as unknown[]).map(() => ok('n0')));

      const input = { Id: '001OLD1', Name: 'A' };
      await manager.writeToPreviewOrg({ Account: [input] });
      expect(input).toEqual({ Id: '001OLD1', Name: 'A' });
    });

    it('writes parents-before-children across types', async () => {
      const { manager, sobject } = setupLiveOrg(async records => (records as unknown[]).map(() => ok('id')));

      await manager.writeToPreviewOrg({ Account: [{ Name: 'A' }], Contact: [{ LastName: 'C' }] });

      // Write order = forward map order (Account then Contact).
      expect(sobject.mock.calls.map(c => c[0])).toEqual(['Account', 'Contact']);
    });

    it('does not write when the object name is not a valid SObject API name', async () => {
      const { manager, create, upsert } = setupLiveOrg(async () => []);

      await expect(manager.writeToPreviewOrg({ 'Account; DROP': [{ Name: 'A' }] })).rejects.toThrow(
        'Invalid SObject API name'
      );
      // Validation runs before any DML — nothing written.
      expect(create).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    });

    it('maps jsforce errorCode to statusCode on failures', async () => {
      const { manager } = setupLiveOrg(async () => [fail('REQUIRED_FIELD_MISSING', 'Required fields are missing')]);

      const { records } = await manager.writeToPreviewOrg({ Account: [{}] });
      // Both attempts fail (retry re-runs the same impl), so the record is flagged retried.
      expect(records.Account).toEqual([
        {
          success: false,
          errors: [{ statusCode: 'REQUIRED_FIELD_MISSING', message: 'Required fields are missing', fields: undefined }],
          retried: true
        }
      ]);
    });

    it('retries only the failed records once and flags them retried on recovery', async () => {
      // First attempt: record 0 ok, record 1 fails. Retry pass (just record 1) succeeds.
      let attempt = 0;
      const { manager, create } = setupLiveOrg(async records => {
        attempt += 1;
        if (attempt === 1) {
          return (records as unknown[]).map((_, i) => (i === 1 ? fail('UNABLE_TO_LOCK_ROW', 'locked') : ok('000')));
        }
        return [ok('001')]; // retry batch carries only the previously-failed record
      });

      const { records } = await manager.writeToPreviewOrg({ Account: [{ Name: 'A' }, { Name: 'B' }] });

      // Two create calls: initial (2 records) + retry (1 record).
      expect(create).toHaveBeenCalledTimes(2);
      expect((create.mock.calls[1][0] as unknown[]).length).toBe(1);
      expect(records.Account[0]).toEqual({ success: true, id: '000' });
      expect(records.Account[1]).toEqual({ success: true, id: '001', retried: true });
    });

    it('does not retry when every record succeeds on the first attempt', async () => {
      const { manager, create } = setupLiveOrg(async records => (records as unknown[]).map(() => ok('000')));

      await manager.writeToPreviewOrg({ Account: [{ Name: 'A' }] });
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('degrades a thrown write call into per-record failures instead of rejecting', async () => {
      const { manager } = setupLiveOrg(async () => {
        throw new Error('network blip');
      });

      const { records } = await manager.writeToPreviewOrg({ Account: [{ Name: 'A' }, { Name: 'B' }] });

      // Every record fails on both attempts (throw), so all are flagged retried.
      expect(records.Account).toEqual([
        { success: false, errors: [{ message: 'network blip' }], retried: true },
        { success: false, errors: [{ message: 'network blip' }], retried: true }
      ]);
    });

    it('returns an empty results array for a type with no records (no write call)', async () => {
      const { manager, create, upsert } = setupLiveOrg(async () => []);

      const { records } = await manager.writeToPreviewOrg({ Account: [] });
      expect(records).toEqual({ Account: [] });
      expect(create).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    });

    it('chunks >200 records into multiple write calls and returns results in input order', async () => {
      // 450 records → 200 + 200 + 50 across three create calls. Each call's
      // SaveResults are keyed off the record's own index so we can assert order.
      const records = Array.from({ length: 450 }, (_, i) => ({ Name: `R${i}` }));
      let seen = 0;
      const { manager, create } = setupLiveOrg(async chunk => {
        const base = seen;
        seen += (chunk as unknown[]).length;
        return (chunk as unknown[]).map((_, i) => ok(String(base + i)));
      });

      const { records: out } = await manager.writeToPreviewOrg({ Account: records });

      // Three create calls, chunked 200 / 200 / 50 (never exceeding the ceiling).
      expect(create).toHaveBeenCalledTimes(3);
      expect((create.mock.calls[0][0] as unknown[]).length).toBe(200);
      expect((create.mock.calls[1][0] as unknown[]).length).toBe(200);
      expect((create.mock.calls[2][0] as unknown[]).length).toBe(50);
      // One result per input record, in input order, with no retry (all ok).
      expect(out.Account).toHaveLength(450);
      expect(out.Account[0]).toEqual({ success: true, id: '0' });
      expect(out.Account[449]).toEqual({ success: true, id: '449' });
    });

    it('a thrown chunk fails only its own records; other chunks keep their real outcomes', async () => {
      // 250 records → chunk 0 (200) succeeds, chunk 1 (50) throws on the first
      // pass. The 50 failed records retry as their own single pass (≤200), so
      // they end up flagged retried; the 200 successes are untouched.
      const records = Array.from({ length: 250 }, (_, i) => ({ Name: `R${i}` }));
      const { manager, create } = setupLiveOrg(async chunk => {
        const arr = chunk as unknown[];
        if (arr.length === 50) {
          throw new Error('chunk blip');
        }
        return arr.map((_, i) => ok(String(i)));
      });

      const { records: out } = await manager.writeToPreviewOrg({ Account: records });

      expect(out.Account).toHaveLength(250);
      // The first 200 (chunk 0) succeeded on the first pass — never retried.
      expect(out.Account[0]).toEqual({ success: true, id: '0' });
      expect(out.Account[199]).toEqual({ success: true, id: '199' });
      // The last 50 (chunk 1) threw on both the initial and the retry pass.
      expect(out.Account[200]).toEqual({ success: false, errors: [{ message: 'chunk blip' }], retried: true });
      expect(out.Account[249]).toEqual({ success: false, errors: [{ message: 'chunk blip' }], retried: true });
      // Calls: initial 200-chunk (ok) + initial 50-chunk (throw) + retry 50-chunk (throw) = 3.
      expect(create).toHaveBeenCalledTimes(3);
    });

    it('throws PreviewOrgExpiredError when no live preview org exists', async () => {
      const storage = createStorage([]);
      const { conn } = createSourceConnection('00Dsrc000000000AAA');
      const manager = new OrgManager(storage, async () => conn, createUiService(), logger);

      await expect(manager.writeToPreviewOrg({ Account: [{ Name: 'A' }] })).rejects.toThrow(
        'No live preview org exists'
      );
    });
  });
});
