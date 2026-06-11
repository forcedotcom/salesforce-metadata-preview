import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AuthInfo, Connection } from '@salesforce/core';
import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { ILogger } from '../../../src/sdk/logger';
import { createStubLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../src/runtime/orgManager/createOrg', () => ({ createOrg: jest.fn() }));

/**
 * Regression test for the ~/.sfdx preview-token leak (Option C).
 *
 * Drives the REAL `@salesforce/core` `AuthInfo` through `buildConnection` (only
 * `Connection.create` is stubbed, to avoid the version-probe DNS lookup) under an
 * isolated HOME, and asserts:
 *   1. no `<username>.json` is written under the redirected `~/.sfdx`, and no file
 *      anywhere under it contains the access token (i.e. nothing is persisted), and
 *   2. an explicit `save()` — which `Org.create`'s determineOrg and the deploy's
 *      retrieveMaxApiVersion both call later — still writes nothing, because the
 *      synthetic username keeps `AuthInfo.save` on its opaque no-op branch.
 *
 * The token-as-username form this replaced fell through to `retrieveUserInfo →
 * save`, writing the JWT to `~/.sfdx/<realUsername>.json`.
 */
describe('OrgManager preview-token leak (real @salesforce/core, isolated HOME)', () => {
  const mockedCreateOrg = createOrg as jest.MockedFunction<typeof createOrg>;
  const ACCESS_TOKEN = 'PREVIEW!ThisIsAFakePreviewJwt.AAAA.BBBB';
  const PREVIEW_ORG_ID = '00Dprv000000000AAA';

  let tmpHome: string;
  let prevHome: string | undefined;
  let prevUserProfile: string | undefined;
  let logger: ILogger;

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
    save: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
    get: jest.fn(async () => undefined)
  });

  const sourceConnection = {
    getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' }))
  } as unknown as Connection;

  const newRecord: PreviewOrgRecord = {
    orgId: PREVIEW_ORG_ID,
    username: 'preview@example.com',
    recordId: 'a00rec000000000AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    sourceOrgId: '00Dsrc000000000AAA'
  };

  // Recursively collect every regular file under `dir` (the isolated state root).
  const filesUnder = (dir: string): string[] => {
    if (!fs.existsSync(dir)) {
      return [];
    }
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? filesUnder(full) : [full];
    });
  };

  beforeEach(() => {
    logger = createStubLogger();
    jest.restoreAllMocks();
    mockedCreateOrg.mockReset();

    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-leak-home-'));
    prevHome = process.env.HOME;
    prevUserProfile = process.env.USERPROFILE;
    // @salesforce/core derives ~/.sfdx from os.homedir(), which reads these.
    process.env.HOME = tmpHome;
    process.env.USERPROFILE = tmpHome;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('builds the preview Connection via real AuthInfo and writes NO token file under ~/.sfdx', async () => {
    mockedCreateOrg.mockResolvedValue({ record: newRecord, accessToken: ACCESS_TOKEN });

    // Only stub the network-touching Connection.create; keep the real AuthInfo so
    // buildConnection's create+update path runs against actual @salesforce/core.
    let builtAuthInfo: AuthInfo | undefined;
    jest.spyOn(Connection, 'create').mockImplementation(async (opts: any) => {
      builtAuthInfo = opts.authInfo as AuthInfo;
      return {} as Connection;
    });

    const manager = new OrgManager(createStorage(), async () => sourceConnection, createUiService(), logger);
    const handle = await manager.getOrCreatePreviewOrg();

    expect(handle?.record).toBe(newRecord);
    expect(builtAuthInfo).toBeDefined();

    // The synthetic opaque username keeps save() on its no-op branch...
    expect(builtAuthInfo!.getUsername()).toBe(`${PREVIEW_ORG_ID}!preview`);
    // ...while getConnectionOptions hands back the REAL injected token (the
    // Connection authenticates with the preview JWT, not the synthetic username).
    expect(builtAuthInfo!.getConnectionOptions().accessToken).toBe(ACCESS_TOKEN);
    expect(builtAuthInfo!.isAccessTokenFlow()).toBe(true);

    // Force the persistence path that determineOrg / retrieveMaxApiVersion hit later.
    await builtAuthInfo!.save({ instanceApiVersion: '60.0' });

    const sfdxDir = path.join(tmpHome, '.sfdx');
    const written = filesUnder(sfdxDir);
    // No per-username auth file.
    expect(written.some(f => f.endsWith(`${newRecord.username}.json`))).toBe(false);
    expect(written.some(f => f.endsWith(`${PREVIEW_ORG_ID}!preview.json`))).toBe(false);
    // The token never lands on disk in ANY file under the state dir.
    for (const file of written) {
      expect(fs.readFileSync(file, 'utf8')).not.toContain(ACCESS_TOKEN);
    }
  });
});
