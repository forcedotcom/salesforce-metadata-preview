import { readdir } from 'node:fs/promises';
import { VSCodePreviewStorage } from '../../src/adapters/vscodePreviewStorage';
import { PreviewOrgConfig } from '../../src/adapters/previewOrgConfig';

jest.mock('node:fs/promises', () => ({ readdir: jest.fn() }));
const mockReaddir = readdir as jest.MockedFunction<typeof readdir>;

describe('VSCodePreviewStorage', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    mockReaddir.mockReset();
  });

  it('list() enumerates *.preview.json config files into PreviewOrgRecords', async () => {
    mockReaddir.mockResolvedValue(['00Dprv000000000AAA.preview.json', 'orgs.json', 'something.else'] as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        const map: Record<string, any> = {
          orgId: '00Dprv000000000AAA',
          username: 'preview@example.com',
          recordId: 'a00xx0000000001AAA',
          instanceUrl: 'https://example.my.salesforce.com',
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
      instanceUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      isDeploymentDone: true,
      isPermsetAssignmentDone: false
    });
    // No token persisted in the config-only store.
    expect(result[0]).not.toHaveProperty('accessToken');
  });

  it('list() returns [] when the state folder is missing', async () => {
    mockReaddir.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    const storage = new VSCodePreviewStorage();
    expect(await storage.list()).toEqual([]);
  });

  it('list() skips a legacy config lacking a recordId', async () => {
    mockReaddir.mockResolvedValue(['00Dprv000000000AAA.preview.json'] as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      // Legacy on-disk record predates `recordId` — get('recordId') is undefined.
      get: jest.fn(() => undefined)
    } as any);

    const storage = new VSCodePreviewStorage();
    expect(await storage.list()).toEqual([]);
  });

  it('list() skips a config missing username or instanceUrl', async () => {
    mockReaddir.mockResolvedValue(['00Dprv000000000AAA.preview.json'] as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => (key === 'recordId' ? 'a00xx0000000001AAA' : undefined))
    } as any);

    const storage = new VSCodePreviewStorage();
    expect(await storage.list()).toEqual([]);
  });

  it('save() writes every field to the per-org config, including instanceUrl, and no token', async () => {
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
      instanceUrl: 'https://example.my.salesforce.com',
      loginUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      createdAt: '2026-05-01T00:00:00Z',
      isDeploymentDone: false
    });

    expect(configSet).toHaveBeenCalledWith('orgId', '00Dprv000000000AAA');
    expect(configSet).toHaveBeenCalledWith('username', 'preview@example.com');
    expect(configSet).toHaveBeenCalledWith('recordId', 'a00xx0000000001AAA');
    expect(configSet).toHaveBeenCalledWith('instanceUrl', 'https://example.my.salesforce.com');
    expect(configSet).toHaveBeenCalledWith('sourceOrgId', '00Dsrc000000000AAA');
    expect(configSet).toHaveBeenCalledWith('isDeploymentDone', false);
    expect(configSet).not.toHaveBeenCalledWith('accessToken', expect.anything());
    expect(configWrite).toHaveBeenCalled();
  });

  it('delete() unlinks the per-org config when present', async () => {
    const unlinkMock = jest.fn(async () => undefined);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      unlink: unlinkMock
    } as any);

    const storage = new VSCodePreviewStorage();
    await storage.delete('00Dprv000000000AAA');

    expect(unlinkMock).toHaveBeenCalled();
  });

  it('delete() tolerates a missing config file', async () => {
    const unlinkMock = jest.fn(async () => undefined);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => false),
      unlink: unlinkMock
    } as any);

    const storage = new VSCodePreviewStorage();
    await expect(storage.delete('does-not-exist')).resolves.toBeUndefined();
    expect(unlinkMock).not.toHaveBeenCalled();
  });

  it('get() loads the single config file directly', async () => {
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        const map: Record<string, any> = {
          orgId: '00Dprv000000000AAA',
          username: 'preview@example.com',
          recordId: 'a00xx0000000001AAA',
          instanceUrl: 'https://example.my.salesforce.com'
        };
        return map[key];
      })
    } as any);

    const storage = new VSCodePreviewStorage();
    const record = await storage.get('00Dprv000000000AAA');
    expect(record?.orgId).toBe('00Dprv000000000AAA');
    expect(record?.recordId).toBe('a00xx0000000001AAA');
  });

  it('get() returns undefined when the config file does not exist', async () => {
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => false)
    } as any);

    const storage = new VSCodePreviewStorage();
    expect(await storage.get('missing')).toBeUndefined();
  });

  it('save() writes projectId to config when defined', async () => {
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
      instanceUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      projectId: 'abc123hash'
    });

    expect(configSet).toHaveBeenCalledWith('projectId', 'abc123hash');
  });

  it('save() does NOT write projectId when undefined', async () => {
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
      instanceUrl: 'https://example.my.salesforce.com'
    });

    expect(configSet).not.toHaveBeenCalledWith('projectId', expect.anything());
  });

  it('loadRecord() reads projectId from config', async () => {
    mockReaddir.mockResolvedValue(['00Dprv000000000AAA.preview.json'] as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        const map: Record<string, any> = {
          orgId: '00Dprv000000000AAA',
          username: 'preview@example.com',
          recordId: 'a00xx0000000001AAA',
          instanceUrl: 'https://example.my.salesforce.com',
          projectId: 'abc123hash'
        };
        return map[key];
      })
    } as any);

    const storage = new VSCodePreviewStorage();
    const records = await storage.list();

    expect(records[0].projectId).toBe('abc123hash');
  });

  it('legacy record without projectId reads back as undefined', async () => {
    mockReaddir.mockResolvedValue(['00Dprv000000000AAA.preview.json'] as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        const map: Record<string, any> = {
          orgId: '00Dprv000000000AAA',
          username: 'preview@example.com',
          recordId: 'a00xx0000000001AAA',
          instanceUrl: 'https://example.my.salesforce.com'
        };
        return map[key];
      })
    } as any);

    const storage = new VSCodePreviewStorage();
    const records = await storage.list();

    expect(records[0].projectId).toBeUndefined();
  });
});

describe('VSCodePreviewStorage org id validation', () => {
  const GOOD = '00Dprv000000000AAA';
  const logger = () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }) as any;

  beforeEach(() => {
    jest.restoreAllMocks();
    mockReaddir.mockReset();
  });

  it('get/save/delete ignore a bad org id, warn, and never open a config', async () => {
    const create = jest.spyOn(PreviewOrgConfig, 'create');
    const log = logger();
    const storage = new VSCodePreviewStorage(log);
    expect(await storage.get('../../etc/passwd')).toBeUndefined();
    await expect(
      storage.save({ orgId: '../x', username: 'u', recordId: 'r', instanceUrl: 'i' } as any)
    ).rejects.toThrow('invalid org id');
    await storage.delete('00D');
    expect(create).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(3);
  });

  it('list() skips files whose name is not an org id', async () => {
    mockReaddir.mockResolvedValue([`${GOOD}.preview.json`, '..evil.preview.json'] as any);
    const create = jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((k: string) => ({ username: 'u', recordId: 'r', instanceUrl: 'i' })[k as 'username'])
    } as any);
    const log = logger();
    const result = await new VSCodePreviewStorage(log).list();
    expect(result.map(r => r.orgId)).toEqual([GOOD]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('drops a record whose stored orgId is invalid', async () => {
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((k: string) => ({ orgId: '../bad', username: 'u', recordId: 'r', instanceUrl: 'i' })[k as 'orgId'])
    } as any);
    expect(await new VSCodePreviewStorage(logger()).get(GOOD)).toBeUndefined();
  });

  it('accepts 15 and 18 char org ids', async () => {
    jest
      .spyOn(PreviewOrgConfig, 'create')
      .mockResolvedValue({ exists: jest.fn(async () => false), get: jest.fn() } as any);
    const log = logger();
    const storage = new VSCodePreviewStorage(log);
    await storage.get('00Dprv000000000');
    await storage.get(GOOD);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each(['00Dprv0000000000', '00Dprv00000000000', '00Dprv00000000', '00Dprv0000000000000'])(
    'rejects %p (not 15 or 18 chars)',
    async id => {
      const create = jest.spyOn(PreviewOrgConfig, 'create');
      const log = logger();
      expect(await new VSCodePreviewStorage(log).get(id)).toBeUndefined();
      expect(create).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledTimes(1);
    }
  );
});
