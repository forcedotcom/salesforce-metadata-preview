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
  showError: jest.fn(), showWarning: jest.fn(), showInfo: jest.fn(),
  withProgress: jest.fn(async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()) as unknown as IUIService['withProgress']
});

const makeStorage = (record: PreviewOrgRecord) => {
  const records = [record];
  return {
    list: jest.fn(async () => [...records]),
    get: jest.fn(async (orgId: string) => records.find(r => r.orgId === orgId)),
    save: jest.fn(async (next: PreviewOrgRecord) => { records.push(next); }),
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
  let previousDnsTimeout: string | undefined;
  let realHomedir: typeof os.homedir;
  let logger: ILogger;
  let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;

  const sourceConnection = {
    getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' }),
    tooling: { sobject: () => ({ retrieve: async () => ({ Status: 'CREATED', AccessToken: token }) }) }
  } as unknown as Connection;

  const makeRecord = (createdAt = new Date(Date.now() - 11 * 60 * 1000).toISOString()): PreviewOrgRecord => ({
    orgId, username: 'preview@example.com', recordId: 'a00rec000000000AAA',
    instanceUrl: origin, sourceOrgId: '00Dsrc000000000AAA', createdAt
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

    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ version: '60.0', url: '/services/data/v60.0' }]));
    };
    server = http.createServer((req, res) => handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    osRuntime.homedir = realHomedir;
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousUserProfile;
    if (previousKeychain === undefined) delete process.env.SF_USE_GENERIC_UNIX_KEYCHAIN;
    else process.env.SF_USE_GENERIC_UNIX_KEYCHAIN = previousKeychain;
    if (previousDnsTimeout === undefined) delete process.env.SFDX_DNS_TIMEOUT;
    else process.env.SFDX_DNS_TIMEOUT = previousDnsTimeout;
    fs.rmSync(tmpHome, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const run = async (record: PreviewOrgRecord, timeoutMs = 5_000) => {
    const storage = makeStorage(record);
    const manager = new OrgManager(storage, async () => sourceConnection, uiService(), logger, undefined, timeoutMs);
    let error: unknown;
    let handle: Awaited<ReturnType<typeof manager.getOrCreatePreviewOrg>>;
    try { handle = await manager.getOrCreatePreviewOrg(); } catch (e) { error = e; }
    return { storage, error, handle };
  };

  it('reuses the existing record when the real Salesforce endpoint answers 200', async () => {
    handler = (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); };
    const record = makeRecord();
    const result = await run(record);
    expect(result.handle?.record.orgId).toBe(record.orgId);
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('deletes an old record when real core reports INVALID_SESSION_ID on 401', async () => {
    handler = (_req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify([{ message: 'expired', errorCode: 'INVALID_SESSION_ID' }])); };
    const result = await run(makeRecord());
    expect(result.storage.records).toHaveLength(0);
    expect(mockedCreateOrg).toHaveBeenCalledTimes(1);
  });

  it('keeps a young record when real core reports INVALID_SESSION_ID on 401', async () => {
    handler = (_req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify([{ message: 'expired', errorCode: 'INVALID_SESSION_ID' }])); };
    const result = await run(makeRecord(new Date(Date.now() - 5_000).toISOString()));
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('auth-rejected-young');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('keeps the record when real jsforce parses an HTTP 503', async () => {
    handler = (_req, res) => { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify([{ message: 'busy', errorCode: 'ERROR_HTTP_503' }])); };
    const result = await run(makeRecord());
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('http-error');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('keeps the record when the real HTTP transport resets the socket', async () => {
    handler = (_req, _res) => { (_req.socket as import('net').Socket).destroy(); };
    const result = await run(makeRecord());
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('transport');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('times out a real request that never responds', async () => {
    handler = () => undefined;
    const result = await run(makeRecord(), 100);
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('timeout');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('classifies a real core DNS failure from Connection.create as dns', async () => {
    previousDnsTimeout = process.env.SFDX_DNS_TIMEOUT;
    process.env.SFDX_DNS_TIMEOUT = '3';
    const record = { ...makeRecord(), instanceUrl: 'https://nonexistent-w24932247.invalid' };
    const result = await run(record, 10_000);
    expect(result.error).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((result.error as PreviewOrgTemporarilyUnavailableError).errorCode).toBe('dns');
    expect(result.storage.records).toHaveLength(1);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  }, 10_000);
});
