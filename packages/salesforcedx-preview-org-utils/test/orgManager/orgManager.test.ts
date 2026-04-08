import { AuthInfo, AuthRemover, ConfigAggregator, Connection, Org, StateAggregator } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrgConfig } from '../../src/config/previewOrgConfig';
import { OrgManager } from '../../src/orgManager/orgManager';
import { createOrg } from '../../src/orgManager/createOrg';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';

jest.mock('../../src/orgManager/createOrg', () => ({
  createOrg: jest.fn()
}));

describe('OrgManager', () => {
  const mockedCreateOrg = createOrg as jest.MockedFunction<typeof createOrg>;

  const createUiService = (): UIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(
      async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
    ) as unknown as UIService['withProgress']
  });

  beforeEach(() => {
    initializeTestLogger();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    disposeTestLogger();
  });

  it('returns existing preview org when token is valid', async () => {
    const previewOrg = {
      getUsername: jest.fn(() => 'preview@example.com'),
      getOrgId: jest.fn(() => '00Dprv000000000AAA')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce(previewOrg);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn(() => '00Dsrc000000000AAA')
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => undefined)
    } as any);

    const manager = new OrgManager(createUiService());
    const result = await manager.getOrCreatePreviewOrg();

    expect(result).toBe(previewOrg);
    expect(mockedCreateOrg).not.toHaveBeenCalled();
  });

  it('creates a new preview org when none exists', async () => {
    const created = {
      getUsername: jest.fn(() => 'newpreview@example.com')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => []),
        update: jest.fn(),
        write: jest.fn(async () => undefined)
      }
    } as any);
    jest.spyOn(Org, 'create').mockResolvedValue({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any);
    mockedCreateOrg.mockResolvedValue(created);

    const manager = new OrgManager(createUiService());
    const result = await manager.getOrCreatePreviewOrg();

    expect(result).toBe(created);
    expect(mockedCreateOrg).toHaveBeenCalled();
  });

  it('marks preview org dirty when config exists', async () => {
    const previewOrg = {
      getUsername: jest.fn(() => 'preview@example.com'),
      getOrgId: jest.fn(() => '00Dprv000000000AAA')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce(previewOrg);
    jest
      .spyOn(PreviewOrgConfig, 'create')
      .mockResolvedValueOnce({
        exists: jest.fn(async () => true),
        get: jest.fn(() => '00Dsrc000000000AAA')
      } as any)
      .mockResolvedValueOnce({
        exists: jest.fn(async () => true),
        set: jest.fn(),
        write: jest.fn(async () => undefined)
      } as any);

    const manager = new OrgManager(createUiService());
    await manager.markPreviewOrgDirty();

    const cfg = (PreviewOrgConfig.create as jest.Mock).mock.results[1].value;
    await expect(cfg).resolves.toMatchObject({ write: expect.any(Function) });
  });

  it('deleteCurrentPreviewOrg removes auth and preview config', async () => {
    const previewOrg = {
      getUsername: jest.fn(() => 'preview@example.com'),
      getOrgId: jest.fn(() => '00Dprv000000000AAA')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce(previewOrg);
    jest
      .spyOn(PreviewOrgConfig, 'create')
      .mockResolvedValueOnce({
        exists: jest.fn(async () => true),
        get: jest.fn(() => '00Dsrc000000000AAA')
      } as any)
      .mockResolvedValueOnce({
        exists: jest.fn(async () => true),
        unlink: jest.fn(async () => undefined),
        getPath: jest.fn(() => '/tmp/config.json')
      } as any);

    jest.spyOn(AuthRemover, 'create').mockResolvedValue({
      removeAuth: jest.fn(async () => undefined)
    } as any);

    const manager = new OrgManager(createUiService());
    await manager.deleteCurrentPreviewOrg();

    expect(AuthRemover.create).toHaveBeenCalled();
  });

  it('returns undefined when preview source org does not match current org', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc_CURRENT') } as any)
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dprv000000000AAA') } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn(() => '00Dsrc_OTHER')
    } as any);

    const manager = new OrgManager(createUiService());
    await expect(manager.getCurrentPreviewOrg()).resolves.toBeUndefined();
  });

  it('deleteAllPreviewOrgs exits when no preview orgs found', async () => {
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'normal@example.com', isPreview: false }])
      }
    } as any);

    const manager = new OrgManager(createUiService());
    await expect(manager.deleteAllPreviewOrgs()).resolves.toBeUndefined();
  });

  it('markPreviewOrgDirty exits when no current preview org exists', async () => {
    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [])
      }
    } as any);
    jest.spyOn(Org, 'create').mockResolvedValue({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any);

    const manager = new OrgManager(createUiService());
    await expect(manager.markPreviewOrgDirty()).resolves.toBeUndefined();
  });

  it('creates new preview org when existing token is invalid', async () => {
    const previewOrg = {
      getUsername: jest.fn(() => 'preview@example.com'),
      getOrgId: jest.fn(() => '00Dprv000000000AAA')
    } as unknown as Org;
    const newlyCreated = {
      getUsername: jest.fn(() => 'newpreview@example.com')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }]),
        update: jest.fn(),
        write: jest.fn(async () => undefined)
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce(previewOrg)
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn(() => '00Dsrc000000000AAA')
    } as any);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({} as any);
    jest.spyOn(Connection, 'create').mockResolvedValue({
      refreshAuth: jest.fn(async () => {
        throw new Error('expired');
      })
    } as any);
    mockedCreateOrg.mockResolvedValue(newlyCreated);

    const manager = new OrgManager(createUiService());
    await expect(manager.getOrCreatePreviewOrg()).resolves.toBe(newlyCreated);
  });

  it('returns undefined when preview org has expired', async () => {
    const expiredDate = new Date();
    expiredDate.setDate(expiredDate.getDate() - 1); // Yesterday

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dprv000000000AAA') } as any);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        if (key === 'sourceOrgId') return '00Dsrc000000000AAA';
        if (key === 'expiresAt') return expiredDate.toISOString();
        return undefined;
      })
    } as any);

    const manager = new OrgManager(createUiService());
    await expect(manager.getCurrentPreviewOrg()).resolves.toBeUndefined();
  });

  it('returns preview org when not expired', async () => {
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 1); // Tomorrow

    const previewOrg = {
      getUsername: jest.fn(() => 'preview@example.com'),
      getOrgId: jest.fn(() => '00Dprv000000000AAA')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce(previewOrg);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        if (key === 'sourceOrgId') return '00Dsrc000000000AAA';
        if (key === 'expiresAt') return futureDate.toISOString();
        return undefined;
      })
    } as any);

    const manager = new OrgManager(createUiService());
    await expect(manager.getCurrentPreviewOrg()).resolves.toBe(previewOrg);
  });

  it('returns preview org when expiresAt is not set', async () => {
    const previewOrg = {
      getUsername: jest.fn(() => 'preview@example.com'),
      getOrgId: jest.fn(() => '00Dprv000000000AAA')
    } as unknown as Org;

    jest.spyOn(ConfigAggregator, 'clearInstance').mockResolvedValue(undefined as any);
    jest.spyOn(StateAggregator, 'getInstance').mockResolvedValue({
      orgs: {
        readAll: jest.fn(async () => [{ username: 'preview@example.com', isPreview: true }])
      }
    } as any);
    jest
      .spyOn(Org, 'create')
      .mockResolvedValueOnce({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') } as any)
      .mockResolvedValueOnce(previewOrg);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      exists: jest.fn(async () => true),
      get: jest.fn((key: string) => {
        if (key === 'sourceOrgId') return '00Dsrc000000000AAA';
        if (key === 'expiresAt') return undefined;
        return undefined;
      })
    } as any);

    const manager = new OrgManager(createUiService());
    await expect(manager.getCurrentPreviewOrg()).resolves.toBe(previewOrg);
  });
});
