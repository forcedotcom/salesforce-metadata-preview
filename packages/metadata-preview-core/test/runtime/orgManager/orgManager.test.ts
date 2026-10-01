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
