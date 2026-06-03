import { AuthInfo, AuthRemover, ConfigAggregator, StateAggregator } from '@salesforce/core';
import { PreviewOrgRecord } from '@salesforce/metadata-preview-core';
import { VSCodePreviewStorage } from '../../src/adapters/vscodePreviewStorage';
import { PreviewOrgConfig } from '../../src/adapters/previewOrgConfig';

/**
 * Integration round-trip test for `VSCodePreviewStorage`.
 *
 * Heavily mocks the three on-disk join sources (`AuthInfo`, `StateAggregator`,
 * `PreviewOrgConfig`) using a shared in-memory backing store keyed by username
 * + orgId. The point is to assert FIELD FIDELITY — every field that goes in
 * via `save()` comes out via `list()` and `get()` unchanged, including the
 * pipeline-state booleans (`isDeploymentDone`, `isPermsetAssignmentDone`).
 */
describe('VSCodePreviewStorage round-trip', () => {
  /** Mirrors `~/.sfdx/<username>.json` — credentials only. */
  type AuthFile = {
    username: string;
    orgId?: string;
    accessToken?: string;
    instanceUrl?: string;
  };
  /** Mirrors the orgs.json `isPreview` tag map. */
  type OrgTagFile = {
    username: string;
    isPreview?: boolean;
  };
  /** Mirrors a `PreviewOrgConfig` per-org file under `~/.sfdx/preview-orgs/<orgId>.json`. */
  type ConfigFile = {
    orgId: string;
    username?: string;
    recordId?: string;
    loginUrl?: string;
    userId?: string;
    sourceOrgId?: string;
    createdAt?: string;
    expiresAt?: string;
    isDeploymentDone?: boolean;
    isPermsetAssignmentDone?: boolean;
  };

  let authFiles: Map<string, AuthFile>;
  let orgTags: Map<string, OrgTagFile>;
  let configFiles: Map<string, ConfigFile>;

  beforeEach(() => {
    jest.restoreAllMocks();
    authFiles = new Map();
    orgTags = new Map();
    configFiles = new Map();

    // ConfigAggregator.clearInstance is a no-op for the round-trip — accept any call.
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);

    // AuthInfo.create has two call shapes:
    //   - { username, accessTokenOptions } -> save (write)
    //   - { username }                       -> read (getFields)
    jest.spyOn(AuthInfo, 'create').mockImplementation((async (opts: any) => {
      const username: string = opts.username;
      if (opts.accessTokenOptions) {
        const { accessToken, instanceUrl } = opts.accessTokenOptions;
        return {
          save: jest.fn(async () => {
            authFiles.set(username, {
              username,
              accessToken,
              instanceUrl,
              // The orgId is materialized when the config file lands; for the
              // round-trip we synthesize it from any matching configFile when
              // the auth is later read back.
              orgId: authFiles.get(username)?.orgId
            });
          }),
          getFields: jest.fn(() => authFiles.get(username) ?? { username })
        } as any;
      }
      const file = authFiles.get(username);
      if (!file) {
        throw new Error(`No auth for ${username}`);
      }
      return {
        getFields: jest.fn(() => file),
        save: jest.fn(async () => undefined)
      } as any;
    }) as any);

    // StateAggregator drives list() — readAll yields the tag rows; update + write
    // mutate the tag store.
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => Array.from(orgTags.values())),
        update: jest.fn((username: string, fields: any) => {
          const existing = orgTags.get(username) ?? { username };
          orgTags.set(username, { ...existing, ...fields });
        }),
        write: jest.fn(async () => undefined)
      }
    } as any);

    // PreviewOrgConfig.create returns an object backed by `configFiles`.
    jest.spyOn(PreviewOrgConfig, 'create').mockImplementation((async (opts: any) => {
      const orgId: string = opts?.filename?.replace(/\.json$/, '') ?? opts?.orgId ?? 'unknown';
      const ensure = (): ConfigFile => {
        let f = configFiles.get(orgId);
        if (!f) {
          f = { orgId };
          configFiles.set(orgId, f);
        }
        return f;
      };
      const buffer: ConfigFile = configFiles.get(orgId) ? { ...configFiles.get(orgId)! } : { orgId };
      return {
        exists: jest.fn(async () => configFiles.has(orgId)),
        get: jest.fn((key: keyof ConfigFile) => buffer[key]),
        set: jest.fn((key: keyof ConfigFile, value: any) => {
          (buffer as any)[key] = value;
        }),
        write: jest.fn(async () => {
          const target = ensure();
          Object.assign(target, buffer);
          // When the config lands, also materialize the orgId on the matching
          // auth file so subsequent list() round-trips can pick it up.
          if (target.username) {
            const auth = authFiles.get(target.username);
            if (auth) auth.orgId = target.orgId;
          }
        }),
        unlink: jest.fn(async () => {
          configFiles.delete(orgId);
        })
      } as any;
    }) as any);

    // PreviewOrgConfig.getOptions just needs to encode the orgId for the mock above.
    jest.spyOn(PreviewOrgConfig, 'getOptions').mockImplementation(((orgId: string) => ({
      filename: `${orgId}.json`,
      orgId
    })) as any);

    // AuthRemover.removeAuth nukes the auth file and the tag entry.
    jest.spyOn(AuthRemover, 'create').mockResolvedValue({
      removeAuth: jest.fn(async (username: string) => {
        authFiles.delete(username);
        orgTags.delete(username);
      })
    } as any);
  });

  const fullRecord = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dprv000000001AAA',
    username: 'preview@example.com',
    recordId: 'a00xx0000000001AAA',
    accessToken: 'access-token-abc',
    instanceUrl: 'https://example.my.salesforce.com',
    loginUrl: 'https://login.salesforce.com',
    userId: '005xx000000abcd',
    sourceOrgId: '00Dsrc000000001AAA',
    createdAt: '2026-05-01T00:00:00.000Z',
    expiresAt: '2026-05-02T00:00:00.000Z',
    isDeploymentDone: false,
    isPermsetAssignmentDone: false,
    ...overrides
  });

  // Helper: tag the username up-front (mirrors the way the storage marks
  // isPreview during save — the auth file goes down first, then the tag.).
  // For tests where we call save() through the storage, the tag will be set
  // by save() itself; we just need the auth file to have the orgId so list()
  // can join. We pre-seed authFile orgId here so the mock chain matches.
  const seedAuthOrgId = (record: PreviewOrgRecord) => {
    const existing = authFiles.get(record.username);
    if (existing) existing.orgId = record.orgId;
  };

  it('save() then list() yields a record with every field intact', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    seedAuthOrgId(record);

    const list = await storage.list();

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      orgId: record.orgId,
      username: record.username,
      recordId: record.recordId,
      accessToken: record.accessToken,
      instanceUrl: record.instanceUrl,
      loginUrl: record.loginUrl,
      userId: record.userId,
      sourceOrgId: record.sourceOrgId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      isDeploymentDone: record.isDeploymentDone,
      isPermsetAssignmentDone: record.isPermsetAssignmentDone
    });
  });

  it('save() then get() returns the record with every field intact', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    seedAuthOrgId(record);

    const got = await storage.get(record.orgId);

    expect(got).toBeDefined();
    expect(got).toMatchObject({
      orgId: record.orgId,
      username: record.username,
      recordId: record.recordId,
      accessToken: record.accessToken,
      instanceUrl: record.instanceUrl,
      loginUrl: record.loginUrl,
      userId: record.userId,
      sourceOrgId: record.sourceOrgId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      isDeploymentDone: record.isDeploymentDone,
      isPermsetAssignmentDone: record.isPermsetAssignmentDone
    });
  });

  it('save() updates isDeploymentDone and isPermsetAssignmentDone on subsequent writes', async () => {
    const storage = new VSCodePreviewStorage();
    const original = fullRecord({ isDeploymentDone: false, isPermsetAssignmentDone: false });

    await storage.save(original);
    seedAuthOrgId(original);

    // Round 1: read it back, both flags should be false.
    let got = await storage.get(original.orgId);
    expect(got?.isDeploymentDone).toBe(false);
    expect(got?.isPermsetAssignmentDone).toBe(false);

    // Round 2: flip both flags via save.
    await storage.save({ ...original, isDeploymentDone: true, isPermsetAssignmentDone: true });
    seedAuthOrgId(original);

    got = await storage.get(original.orgId);
    expect(got?.isDeploymentDone).toBe(true);
    expect(got?.isPermsetAssignmentDone).toBe(true);
  });

  it('save() preserves optional fields on overwrite (no clobber)', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    seedAuthOrgId(record);

    // Save again with the same record — fields must round-trip unchanged.
    await storage.save(record);
    seedAuthOrgId(record);

    const got = await storage.get(record.orgId);
    expect(got).toMatchObject({
      loginUrl: record.loginUrl,
      userId: record.userId,
      sourceOrgId: record.sourceOrgId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt
    });
  });

  it('delete() removes the record so list() and get() drop it', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    seedAuthOrgId(record);
    expect(await storage.get(record.orgId)).toBeDefined();
    expect(await storage.list()).toHaveLength(1);

    await storage.delete(record.orgId);

    expect(await storage.get(record.orgId)).toBeUndefined();
    expect(await storage.list()).toHaveLength(0);
  });

  it('save() of a record with only required fields still round-trips', async () => {
    const storage = new VSCodePreviewStorage();
    const minimal: PreviewOrgRecord = {
      orgId: '00Dmin000000001AAA',
      username: 'minimal@example.com',
      recordId: 'a00min00000001AAA',
      accessToken: 'tok',
      instanceUrl: 'https://min.my.salesforce.com'
    };

    await storage.save(minimal);
    seedAuthOrgId(minimal);

    const got = await storage.get(minimal.orgId);
    expect(got).toMatchObject({
      orgId: minimal.orgId,
      username: minimal.username,
      recordId: minimal.recordId,
      accessToken: minimal.accessToken,
      instanceUrl: minimal.instanceUrl
    });
    // Optional fields should be undefined, not garbled.
    expect(got?.loginUrl).toBeUndefined();
    expect(got?.userId).toBeUndefined();
    expect(got?.sourceOrgId).toBeUndefined();
    expect(got?.isDeploymentDone).toBeUndefined();
    expect(got?.isPermsetAssignmentDone).toBeUndefined();
  });

  it('skips a legacy record whose config file has no recordId (so it gets recreated)', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord({ orgId: '00Dlegacy0000001AAA', username: 'legacy@example.com' });

    // Write through save() normally so auth + tag + config land...
    await storage.save(record);
    seedAuthOrgId(record);

    // ...then strip recordId from the on-disk config to simulate a record
    // persisted before refresh-on-fetch shipped.
    const config = configFiles.get(record.orgId);
    if (config) delete config.recordId;

    // list() and get() must skip it (treated as absent) so the org is recreated.
    expect(await storage.list()).toHaveLength(0);
    expect(await storage.get(record.orgId)).toBeUndefined();
  });
});
