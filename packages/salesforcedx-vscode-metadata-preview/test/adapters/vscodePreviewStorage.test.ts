import { AuthInfo, AuthRemover, ConfigAggregator, StateAggregator } from '@salesforce/core';
import { VSCodePreviewStorage } from '../../src/adapters/vscodePreviewStorage';
import { PreviewOrgConfig } from '../../src/adapters/previewOrgConfig';

describe('VSCodePreviewStorage', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('list() joins state-aggregator + auth + config into PreviewOrgRecords', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [
          { username: 'preview@example.com', isPreview: true },
          { username: 'normal@example.com', isPreview: false }
        ])
      }
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      getFields: jest.fn(() => ({
        orgId: '00Dprv000000000AAA',
        accessToken: 'token-123',
        instanceUrl: 'https://example.my.salesforce.com'
      }))
    } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        const map: Record<string, any> = {
          recordId: 'a00xx0000000001AAA',
          loginUrl: 'https://example.my.salesforce.com',
          userId: '005xx000',
          sourceOrgId: '00Dsrc000000000AAA',
          createdAt: '2026-05-01T00:00:00.000Z',
          isDeploymentDone: true,
          isPermsetAssignmentDone: false
        };
        return map[key];
      })
    } as any);

    const storage = new VSCodePreviewStorage();
    const result = await storage.list();

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      orgId: '00Dprv000000000AAA',
      username: 'preview@example.com',
      recordId: 'a00xx0000000001AAA',
      accessToken: 'token-123',
      instanceUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      isDeploymentDone: true,
      isPermsetAssignmentDone: false
    });
  });

  it('list() skips legacy preview orgs whose PreviewOrgConfig lacks a recordId', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      getFields: jest.fn(() => ({
        orgId: '00Dprv000000000AAA',
        accessToken: 'token-123',
        instanceUrl: 'https://example.my.salesforce.com'
      }))
    } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      // Legacy on-disk record predates `recordId` — get('recordId') is undefined.
      get: jest.fn(() => undefined)
    } as any);

    const storage = new VSCodePreviewStorage();
    const result = await storage.list();

    expect(result).toEqual([]);
  });

  it('list() skips preview orgs whose AuthInfo lacks an orgId', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      getFields: jest.fn(() => ({}))
    } as any);

    const storage = new VSCodePreviewStorage();
    const result = await storage.list();

    expect(result).toEqual([]);
  });

  it('list() skips preview orgs whose PreviewOrgConfig is missing on disk', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      getFields: jest.fn(() => ({
        orgId: '00Dprv000000000AAA',
        accessToken: 't',
        instanceUrl: 'https://x.my.salesforce.com'
      }))
    } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => false)
    } as any);

    const storage = new VSCodePreviewStorage();
    const result = await storage.list();
    expect(result).toEqual([]);
  });

  it('save() writes auth, tags isPreview, and writes the per-org config', async () => {
    const authSave = jest.fn(async () => undefined);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({ save: authSave } as any);

    const orgsUpdate = jest.fn();
    const orgsWrite = jest.fn(async () => undefined);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        update: orgsUpdate,
        write: orgsWrite
      }
    } as any);

    const configSet = jest.fn();
    const configWrite = jest.fn(async () => undefined);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      set: configSet,
      write: configWrite
    } as any);

    const storage = new VSCodePreviewStorage();
    await storage.save({
      orgId: '00Dprv000000000AAA',
      username: 'preview@example.com',
      recordId: 'a00xx0000000001AAA',
      accessToken: 'tok',
      instanceUrl: 'https://example.my.salesforce.com',
      loginUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      createdAt: '2026-05-01T00:00:00Z',
      isDeploymentDone: false
    });

    expect(authSave).toHaveBeenCalled();
    expect(orgsUpdate).toHaveBeenCalledWith('preview@example.com', expect.objectContaining({ isPreview: true }));
    expect(orgsWrite).toHaveBeenCalledWith('preview@example.com');
    expect(configSet).toHaveBeenCalledWith('orgId', '00Dprv000000000AAA');
    expect(configSet).toHaveBeenCalledWith('recordId', 'a00xx0000000001AAA');
    expect(configSet).toHaveBeenCalledWith('sourceOrgId', '00Dsrc000000000AAA');
    expect(configSet).toHaveBeenCalledWith('isDeploymentDone', false);
    expect(configWrite).toHaveBeenCalled();
  });

  it('save() recovers from AuthInfoOverwriteError by loading existing auth and saving the fresh token', async () => {
    // Every save after the first hits an existing auth file, so
    // AuthInfo.create({ accessTokenOptions }) throws AuthInfoOverwriteError.
    // save() must recover (load by username + save the fresh token) rather than
    // letting the throw bubble — otherwise markPreviewOrgDirty / afterExecute
    // silently fail and isDeploymentDone is never updated.
    const overwriteErr = Object.assign(new Error('overwrite'), { name: 'AuthInfoOverwriteError' });
    const authSave = jest.fn(async () => undefined);
    const authCreate = jest
      .spyOn(AuthInfo, 'create')
      .mockRejectedValueOnce(overwriteErr)
      .mockResolvedValueOnce({ save: authSave } as any);

    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: { update: jest.fn(), write: jest.fn(async () => undefined) }
    } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      set: jest.fn(),
      write: jest.fn(async () => undefined)
    } as any);

    const storage = new VSCodePreviewStorage();
    await expect(
      storage.save({
        orgId: '00Dprv000000000AAA',
        username: 'preview@example.com',
        recordId: 'a00xx0000000001AAA',
        accessToken: 'fresh-tok',
        instanceUrl: 'https://example.my.salesforce.com',
        sourceOrgId: '00Dsrc000000000AAA',
        isDeploymentDone: false
      })
    ).resolves.toBeUndefined();

    // First attempt used the fresh-token path; recovery loaded by username and
    // wrote the fresh token through to the existing auth record.
    expect(authCreate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        accessTokenOptions: expect.objectContaining({ accessToken: 'fresh-tok' })
      })
    );
    expect(authCreate).toHaveBeenNthCalledWith(2, { username: 'preview@example.com' });
    expect(authSave).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'fresh-tok',
        instanceUrl: 'https://example.my.salesforce.com'
      })
    );
  });

  it('save() rethrows non-overwrite AuthInfo errors', async () => {
    jest.spyOn(AuthInfo, 'create').mockRejectedValue(new Error('disk full'));

    const storage = new VSCodePreviewStorage();
    await expect(
      storage.save({
        orgId: '00Dprv000000000AAA',
        username: 'preview@example.com',
        recordId: 'a00xx0000000001AAA',
        accessToken: 'tok',
        instanceUrl: 'https://example.my.salesforce.com'
      })
    ).rejects.toThrow('disk full');
  });

  it('delete() removes auth and unlinks the per-org config', async () => {
    // First, mock list() so get() can return a record
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      getFields: jest.fn(() => ({
        orgId: '00Dprv000000000AAA',
        accessToken: 't',
        instanceUrl: 'https://x.my.salesforce.com'
      }))
    } as any);
    const unlinkMock = jest.fn(async () => undefined);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => (key === 'recordId' ? 'a00xx0000000001AAA' : undefined)),
      unlink: unlinkMock
    } as any);

    const removeAuth = jest.fn(async () => undefined);
    jest.spyOn(AuthRemover, 'create').mockResolvedValue({
      removeAuth
    } as any);

    const storage = new VSCodePreviewStorage();
    await storage.delete('00Dprv000000000AAA');

    expect(removeAuth).toHaveBeenCalledWith('preview@example.com');
    expect(unlinkMock).toHaveBeenCalled();
  });

  it('delete() exits silently when no record matches', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: { readAll: jest.fn(async () => []) }
    } as any);

    const storage = new VSCodePreviewStorage();
    await expect(storage.delete('does-not-exist')).resolves.toBeUndefined();
  });

  it('get() returns the matching record', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      getFields: jest.fn(() => ({
        orgId: '00Dprv000000000AAA',
        accessToken: 't',
        instanceUrl: 'https://x.my.salesforce.com'
      }))
    } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => (key === 'recordId' ? 'a00xx0000000001AAA' : undefined))
    } as any);

    const storage = new VSCodePreviewStorage();
    const record = await storage.get('00Dprv000000000AAA');
    expect(record?.orgId).toBe('00Dprv000000000AAA');
    expect(record?.recordId).toBe('a00xx0000000001AAA');
  });
});
