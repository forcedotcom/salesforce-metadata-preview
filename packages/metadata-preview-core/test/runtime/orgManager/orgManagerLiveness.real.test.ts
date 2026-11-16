import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { Connection } from '@salesforce/core';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { IUIService } from '../../../src/sdk/uiService';
import { ILogger } from '../../../src/sdk/logger';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { PreviewOrgTemporarilyUnavailableError } from '../../../src/sdk/previewOrgErrors';
import { createStubLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../src/runtime/orgManager/createOrg', () => ({ createOrg: jest.fn() }));

const osRuntime = require('os') as { homedir: () => string };
// jsforce's normal retry schedule for 503 is about 31s. Set the real transport's
// retry defaults to zero for this classification suite; requests and Salesforce
// response parsing remain real, while the production backoff itself is not under test.
const jsforceRequest = require('@jsforce/jsforce-node/lib/request') as {
  setDefaults: (defaults: Record<string, unknown>) => void;
};

const uiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
  ) as unknown as IUIService['withProgress']
});

const makeStorage = (record: PreviewOrgRecord) => {
  const records = [record];
  return {
    list: jest.fn(async () => [...records]),
    get: jest.fn(async (orgId: string) => records.find(r => r.orgId === orgId)),
    save: jest.fn(async (next: PreviewOrgRecord) => {
      records.push(next);
    }),
    delete: jest.fn(async (orgId: string) => {
      const index = records.findIndex(r => r.orgId === orgId);
      if (index >= 0) records.splice(index, 1);
    }),
    records
  } as IPreviewStorage & { records: PreviewOrgRecord[] };
};

describe('OrgManager liveness classification with real @salesforce/core/jsforce', () => {
  const mockedCreateOrg = createOrg as jest.MockedFunction<typeof createOrg>;
  const token = 'PREVIEW!real-library-test.access.token';
  const orgId = '00Dprv000000000AAA';
  let server: http.Server;
  let origin: string;
  let tmpHome: string;
  let previousHome: string | undefined;
  let previousUserProfile: string | undefined;
  let previousKeychain: string | undefined;
  let realHomedir: typeof os.homedir;
  let logger: ILogger;
  let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  let pendingResponse: http.ServerResponse | undefined;
  let pendingResponseFinished: Promise<void> | undefined;
  let pendingSocketClosed: Promise<void> | undefined;

  const sourceConnection = {
    getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' }),
    tooling: { sobject: () => ({ retrieve: async () => ({ Status: 'CREATED', AccessToken: token }) }) }
  } as unknown as Connection;

  const makeRecord = (createdAt = new Date(Date.now() - 11 * 60 * 1000).toISOString()): PreviewOrgRecord => ({
    orgId,
    username: 'preview@example.com',
    recordId: 'a00rec000000000AAA',
    instanceUrl: origin,
    sourceOrgId: '00Dsrc000000000AAA',
    createdAt
  });

  beforeAll(() => {
    // Disabling retries is an actual jsforce request transport default, not a mocked
    // response or request result. It keeps 503/reset classification bounded in time.
    jsforceRequest.setDefaults({ retry: { maxRetries: 0 } });
  });

  afterAll(() => {
    jsforceRequest.setDefaults({});
  });

  beforeEach(async () => {
    logger = createStubLogger();
    mockedCreateOrg.mockReset();
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-liveness-home-'));
    previousHome = process.env.HOME;
    previousUserProfile = process.env.USERPROFILE;
    previousKeychain = process.env.SF_USE_GENERIC_UNIX_KEYCHAIN;
    realHomedir = osRuntime.homedir;
    process.env.HOME = tmpHome;
    process.env.USERPROFILE = tmpHome;
    process.env.SF_USE_GENERIC_UNIX_KEYCHAIN = 'true';
    osRuntime.homedir = () => tmpHome;
    fs.mkdirSync(path.join(tmpHome, '.sfdx'), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, '.sfdx', 'alias.json'), '{}');

    pendingResponse = undefined;
    pendingResponseFinished = undefined;
    pendingSocketClosed = undefined;
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ version: '60.0', url: '/services/data/v60.0' }]));
    };
    server = http.createServer((req, res) => handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (pendingResponse && !pendingResponse.writableEnded) {
      pendingResponse.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      pendingResponse.end('{}');
      await pendingResponseFinished;
      await pendingSocketClosed;
      // The response/socket lifecycle is the completion boundary for the real
      // refreshAuth request abandoned by the deadline. Allow its promise
      // continuations to settle before closing the server and resetting jsforce.
      await new Promise<void>(resolve => setImmediate(resolve));
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    osRuntime.homedir = realHomedir;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousKeychain === undefined) delete process.env.SF_USE_GENERIC_UNIX_KEYCHAIN;
    else process.env.SF_USE_GENERIC_UNIX_KEYCHAIN = previousKeychain;
    // Core's file logger can finish writing after the HTTP work settles.
    // Retry transient directory races without hiding a persistent cleanup failure.
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    jest.restoreAllMocks();
  });

  const run = async (record: PreviewOrgRecord, timeoutMs = 5_000) => {
    const storage = makeStorage(record);
    const manager = new OrgManager(storage, async () => sourceConnection, uiService(), logger, undefined, timeoutMs);
    let error: unknown;
    let handle: Awaited<ReturnType<typeof manager.getOrCreatePreviewOrg>>;
    try {
      handle = await manager.getOrCreatePreviewOrg();
    } catch (e) {
      error = e;
    }
    return { storage, error, handle };
  };

  it('reuses the existing record when the real Salesforce endpoint answers 200', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    };
    const record = makeRecord();
    const result = await run(record);
    expect(result.handle?.record.orgId).toBe(record.orgId);
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('deletes an old record when real core reports INVALID_SESSION_ID on 401', async () => {
    handler = (_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ message: 'expired', errorCode: 'INVALID_SESSION_ID' }]));
    };
    const result = await run(makeRecord());
    expect(result.storage.records).toHaveLength(0);
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
  });

  it('keeps a young record when real core reports INVALID_SESSION_ID on 401', async () => {
    handler = (_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ message: 'expired', errorCode: 'INVALID_SESSION_ID' }]));
    };
    const result = await run(makeRecord(new Date(Date.now() - 5_000).toISOString()));
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('auth-rejected-young');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('keeps the record when real jsforce parses an HTTP 503', async () => {
    handler = (_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ message: 'busy', errorCode: 'ERROR_HTTP_503' }]));
    };
    const result = await run(makeRecord());
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('http-error');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('keeps the record when the real HTTP transport resets the socket', async () => {
    handler = (_req, _res) => {
      (_req.socket as import('net').Socket).destroy();
    };
    const result = await run(makeRecord());
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('transport');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  // R3 fallback: the real resolver leaves a native GetAddrInfoReqWrap active
  // after its three-second deadline, so DNS classification is covered by
  // constructed DomainNotFoundError unit tests rather than an external lookup.
  it('times out a real request, then releases and awaits the abandoned build and refreshAuth', async () => {
    const originalCreate = Connection.create;
    let refreshCompletionResolve!: () => void;
    const refreshCompletion = new Promise<void>(resolve => {
      refreshCompletionResolve = resolve;
    });
    // Observe completion without replacing real core results or using a Jest spy.
    Connection.create = (async (...args: Parameters<typeof Connection.create>) => {
      const connection = await originalCreate.apply(Connection, args);
      const originalRefreshAuth = connection.refreshAuth.bind(connection);
      connection.refreshAuth = async () => {
        try {
          await originalRefreshAuth();
        } finally {
          refreshCompletionResolve();
        }
      };
      return connection;
    }) as typeof Connection.create;
    handler = (_req, res) => {
      if (pendingResponse) {
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end('{}');
        return;
      }
      pendingResponse = res;
      pendingResponseFinished = new Promise<void>(resolve => res.once('finish', resolve));
      pendingSocketClosed = new Promise<void>(resolve => res.socket?.once('close', resolve));
    };
    try {
      const result = await run(makeRecord(), 100);
      expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
      expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('timeout');
      expect(result.storage.records).toHaveLength(1);
      expect(mockedCreateOrg).not.toHaveBeenCalled();

      // Release the retained Connection.create response. Any subsequent real
      // refreshAuth request is answered immediately by the handler above.
      expect(pendingResponse).toBeDefined();
      pendingResponse!.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      pendingResponse!.end(JSON.stringify([{ version: '60.0', url: '/services/data/v60.0' }]));
      await pendingResponseFinished;
      await refreshCompletion;
      await pendingSocketClosed;
      pendingResponse = undefined;
    } finally {
      Connection.create = originalCreate;
    }
  });
});
