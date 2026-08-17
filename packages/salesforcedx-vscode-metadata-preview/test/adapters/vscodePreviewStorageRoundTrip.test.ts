import { readdir } from 'node:fs/promises';
import { PreviewOrgRecord } from '@salesforce/metadata-preview-core';
import { VSCodePreviewStorage } from '../../src/adapters/vscodePreviewStorage';
import { PreviewOrgConfig } from '../../src/adapters/previewOrgConfig';

jest.mock('node:fs/promises', () => ({ readdir: jest.fn() }));
const mockReaddir = readdir as jest.MockedFunction<typeof readdir>;

/**
 * Integration round-trip test for `VSCodePreviewStorage`.
 *
 * Mocks the single on-disk source — `PreviewOrgConfig` files under `~/.sfdx/`,
 * enumerated via `fs.readdir` — with an in-memory backing store keyed by orgId.
 * The point is to assert FIELD FIDELITY: every field that goes in via `save()`
 * comes out via `list()` and `get()` unchanged, and that no token is ever
 * persisted.
 */
describe('VSCodePreviewStorage round-trip', () => {
  /** Mirrors a `~/.sfdx/<orgId>.preview.json` file. */
  type ConfigFile = {
    orgId: string;
    username?: string;
    recordId?: string;
    instanceUrl?: string;
    loginUrl?: string;
    userId?: string;
    sourceOrgId?: string;
    createdAt?: string;
    expiresAt?: string;
    isDeploymentDone?: boolean;
    isPermsetAssignmentDone?: boolean;
    deployedComponents?: { fullName: string; type: string }[];
  };

  let configFiles: Map<string, ConfigFile>;

  beforeEach(() => {
    jest.restoreAllMocks();
    configFiles = new Map();

    // list() globs the state folder for *.preview.json entries.
    mockReaddir.mockReset();
    mockReaddir.mockImplementation((async () =>
      Array.from(configFiles.keys()).map(orgId => `${orgId}.preview.json`)) as any);

    // PreviewOrgConfig.getOptions encodes the orgId for the create() mock below.
    jest.spyOn(PreviewOrgConfig, 'getOptions').mockImplementation(((orgId: string) => ({
      filename: `${orgId}.preview.json`,
      orgId
    })) as any);

    jest.spyOn(PreviewOrgConfig, 'create').mockImplementation((async (opts: any) => {
      const orgId: string = opts?.orgId ?? opts?.filename?.replace(/\.preview\.json$/, '') ?? 'unknown';
      const buffer: ConfigFile = configFiles.get(orgId) ? { ...configFiles.get(orgId)! } : { orgId };
      return {
        exists: jest.fn(async () => configFiles.has(orgId)),
        get: jest.fn((key: keyof ConfigFile) => buffer[key]),
        set: jest.fn((key: keyof ConfigFile, value: any) => {
          (buffer as any)[key] = value;
        }),
        write: jest.fn(async () => {
          configFiles.set(orgId, { ...buffer, orgId });
        }),
        unlink: jest.fn(async () => {
          configFiles.delete(orgId);
        })
      } as any;
    }) as any);
  });

  const fullRecord = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dprv000000001AAA',
    username: 'preview@example.com',
    recordId: 'a00xx0000000001AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    loginUrl: 'https://login.salesforce.com',
    userId: '005xx000000abcd',
    sourceOrgId: '00Dsrc000000001AAA',
    createdAt: '2026-05-01T00:00:00.000Z',
    expiresAt: '2026-05-02T00:00:00.000Z',
    isDeploymentDone: false,
    isPermsetAssignmentDone: false,
    deployedComponents: [
      { fullName: 'PagedResult', type: 'ApexClass' },
      { fullName: 'Property__c', type: 'CustomObject' }
    ],
    ...overrides
  });

  it('save() then list() yields a record with every field intact', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    const list = await storage.list();

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      orgId: record.orgId,
      username: record.username,
      recordId: record.recordId,
      instanceUrl: record.instanceUrl,
      loginUrl: record.loginUrl,
      userId: record.userId,
      sourceOrgId: record.sourceOrgId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      isDeploymentDone: record.isDeploymentDone,
      isPermsetAssignmentDone: record.isPermsetAssignmentDone,
      deployedComponents: record.deployedComponents
    });
    // No token ever lands on disk.
    expect(list[0]).not.toHaveProperty('accessToken');
  });

  it('save() then get() returns the record with every field intact', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    const got = await storage.get(record.orgId);

    expect(got).toBeDefined();
    expect(got).toMatchObject({
      orgId: record.orgId,
      username: record.username,
      recordId: record.recordId,
      instanceUrl: record.instanceUrl,
      loginUrl: record.loginUrl,
      userId: record.userId,
      sourceOrgId: record.sourceOrgId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      isDeploymentDone: record.isDeploymentDone,
      isPermsetAssignmentDone: record.isPermsetAssignmentDone,
      deployedComponents: record.deployedComponents
    });
  });

  it('round-trips the destructive-diff baseline (deployedComponents) exactly', async () => {
    const storage = new VSCodePreviewStorage();
    const deployedComponents = [
      { fullName: 'PropertyController', type: 'ApexClass' },
      { fullName: 'propertyTile', type: 'LightningComponentBundle' },
      { fullName: 'Broker__c', type: 'CustomObject' }
    ];
    const record = fullRecord({ deployedComponents });

    await storage.save(record);
    const got = await storage.get(record.orgId);

    // The whole array survives, element-for-element, in order.
    expect(got?.deployedComponents).toEqual(deployedComponents);
  });

  it('leaves deployedComponents undefined when no baseline was ever saved', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord({ deployedComponents: undefined });

    await storage.save(record);
    const got = await storage.get(record.orgId);

    expect(got?.deployedComponents).toBeUndefined();
  });

  it('save() updates isDeploymentDone and isPermsetAssignmentDone on subsequent writes', async () => {
    const storage = new VSCodePreviewStorage();
    const original = fullRecord({ isDeploymentDone: false, isPermsetAssignmentDone: false });

    await storage.save(original);

    let got = await storage.get(original.orgId);
    expect(got?.isDeploymentDone).toBe(false);
    expect(got?.isPermsetAssignmentDone).toBe(false);

    await storage.save({ ...original, isDeploymentDone: true, isPermsetAssignmentDone: true });

    got = await storage.get(original.orgId);
    expect(got?.isDeploymentDone).toBe(true);
    expect(got?.isPermsetAssignmentDone).toBe(true);
  });

  it('save() preserves optional fields on overwrite (no clobber)', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord();

    await storage.save(record);
    await storage.save(record);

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
      instanceUrl: 'https://min.my.salesforce.com'
    };

    await storage.save(minimal);

    const got = await storage.get(minimal.orgId);
    expect(got).toMatchObject({
      orgId: minimal.orgId,
      username: minimal.username,
      recordId: minimal.recordId,
      instanceUrl: minimal.instanceUrl
    });
    expect(got?.loginUrl).toBeUndefined();
    expect(got?.userId).toBeUndefined();
    expect(got?.sourceOrgId).toBeUndefined();
    expect(got?.isDeploymentDone).toBeUndefined();
    expect(got?.isPermsetAssignmentDone).toBeUndefined();
  });

  it('skips a legacy record whose config file has no recordId (so it gets recreated)', async () => {
    const storage = new VSCodePreviewStorage();
    const record = fullRecord({ orgId: '00Dlegacy0000001AAA', username: 'legacy@example.com' });

    await storage.save(record);

    // Strip recordId from the on-disk config to simulate a record persisted
    // before refresh-on-fetch shipped.
    const config = configFiles.get(record.orgId);
    if (config) delete config.recordId;

    expect(await storage.list()).toHaveLength(0);
    expect(await storage.get(record.orgId)).toBeUndefined();
  });
});
