import { Connection, Org } from '@salesforce/core';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import {
  IFileSystem,
  ILogger,
  IPlatformContext,
  IPreviewOrgStore,
  ISourceOrgResolver,
  ITelemetry,
  UIService
} from '../../../src/sdk';
import { PreviewOrgLoader } from '../../../src/runtime/orgManager/previewOrgLoader';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';

jest.mock('../../../src/runtime/orgManager/createOrg', () => ({
  createOrg: jest.fn()
}));

const mockCreateOrg = createOrg as jest.MockedFunction<typeof createOrg>;

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const mockPreviewOrgStore: IPreviewOrgStore = {
  get: jest.fn(),
  save: jest.fn(),
  delete: jest.fn(),
  list: jest.fn(),
  exists: jest.fn()
};

const mockPreviewOrgLoader = {
  load: jest.fn()
} as unknown as PreviewOrgLoader;

const mockSourceOrgResolver: ISourceOrgResolver = {
  getDefaultSourceOrg: jest.fn()
};

const mockFileSystem: IFileSystem = {
  exists: jest.fn(),
  existsSync: jest.fn(),
  isDirectorySync: jest.fn(),
  readDirectory: jest.fn(),
  readDirectorySync: jest.fn(),
  readFile: jest.fn(),
  readFileSync: jest.fn()
};

const mockTelemetry: ITelemetry = {
  sendEvent: jest.fn(),
  sendError: jest.fn(),
  startOperation: jest.fn(() => () => undefined)
};

const mockUi: UIService = {
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, callback: () => Promise<T>): Promise<T> => callback()
  ) as unknown as UIService['withProgress']
};

const mockPlatform: IPlatformContext = {
  fileSystem: mockFileSystem,
  logger: mockLogger,
  telemetry: mockTelemetry,
  ui: mockUi,
  previewOrgStore: mockPreviewOrgStore,
  sourceOrgResolver: mockSourceOrgResolver
};

const makeManager = () => new OrgManager(mockPlatform, mockPreviewOrgLoader);

const mockSourceConnection = {
  getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' }))
} as unknown as Connection;

const mockPreviewOrg = {} as unknown as Org;

describe('OrgManager', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });

  afterEach(() => {
    disposeTestLogger();
  });

  describe('getOrCreatePreviewOrg', () => {
    it('returns existing org when found and valid', async () => {
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([
        { orgId: '00Dprv000000000AAA', sourceOrgId: '00Dsrc000000000AAA', recordId: 'rec001' }
      ]);
      (mockPreviewOrgLoader.load as jest.Mock).mockResolvedValue(mockPreviewOrg);

      const manager = makeManager();
      const result = await manager.getOrCreatePreviewOrg(mockSourceConnection);

      expect(result).toEqual({ org: mockPreviewOrg, orgId: '00Dprv000000000AAA' });
      expect(mockCreateOrg).not.toHaveBeenCalled();
    });

    it('creates new org when no existing preview org for source', async () => {
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([]);
      mockCreateOrg.mockResolvedValue({ orgId: '00Dprv000000001AAA', recordId: 'rec002' });
      (mockPreviewOrgLoader.load as jest.Mock).mockResolvedValue(mockPreviewOrg);

      const manager = makeManager();
      const result = await manager.getOrCreatePreviewOrg(mockSourceConnection);

      expect(result?.orgId).toBe('00Dprv000000001AAA');
      expect(result?.org).toBe(mockPreviewOrg);
      expect(mockCreateOrg).toHaveBeenCalledWith(mockSourceConnection, mockLogger, mockPreviewOrgStore);
      expect(mockPreviewOrgLoader.load).toHaveBeenCalledWith('rec002', mockSourceConnection);
    });

    it('creates new org when credential loading fails after retries', async () => {
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([
        { orgId: '00Dprv000000000AAA', sourceOrgId: '00Dsrc000000000AAA', recordId: 'rec001' }
      ]);
      (mockPreviewOrgStore.delete as jest.Mock).mockResolvedValue(undefined);
      mockCreateOrg.mockResolvedValue({ orgId: '00Dprv000000001AAA', recordId: 'rec002' });
      // load fails 3 times (retry loop), then succeeds for the new org
      (mockPreviewOrgLoader.load as jest.Mock)
        .mockRejectedValueOnce(new Error('token expired'))
        .mockRejectedValueOnce(new Error('token expired'))
        .mockRejectedValueOnce(new Error('token expired'))
        .mockResolvedValue(mockPreviewOrg);

      const manager = makeManager();
      const result = await manager.getOrCreatePreviewOrg(mockSourceConnection);

      expect(result?.orgId).toBe('00Dprv000000001AAA');
      expect(mockCreateOrg).toHaveBeenCalled();
    }, 15000);

    it('cleans up and creates new org when existing entry has no recordId', async () => {
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([
        { orgId: '00Dprv000000000AAA', sourceOrgId: '00Dsrc000000000AAA' } // no recordId
      ]);
      (mockPreviewOrgStore.delete as jest.Mock).mockResolvedValue(undefined);
      mockCreateOrg.mockResolvedValue({ orgId: '00Dprv000000001AAA', recordId: 'rec002' });
      (mockPreviewOrgLoader.load as jest.Mock).mockResolvedValue(mockPreviewOrg);

      const manager = makeManager();
      const result = await manager.getOrCreatePreviewOrg(mockSourceConnection);

      expect(mockPreviewOrgStore.delete).toHaveBeenCalledWith('00Dprv000000000AAA');
      expect(mockCreateOrg).toHaveBeenCalled();
      expect(result?.orgId).toBe('00Dprv000000001AAA');
    });

    it('throws when source org ID is not in connection', async () => {
      const badConnection = {
        getAuthInfoFields: jest.fn(() => ({ orgId: undefined }))
      } as unknown as Connection;

      const manager = makeManager();
      await expect(manager.getOrCreatePreviewOrg(badConnection)).rejects.toThrow('Source org ID not found');
    });
  });

  const mockSourceOrgInfo = {
    username: 'source@example.com',
    orgId: '00Dsrc000000000AAA'
  };

  describe('deleteCurrentPreviewOrg', () => {
    it('deletes the preview org for the current source org', async () => {
      (mockSourceOrgResolver.getDefaultSourceOrg as jest.Mock).mockResolvedValue(mockSourceOrgInfo);
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([
        { orgId: '00Dprv000000000AAA', sourceOrgId: '00Dsrc000000000AAA' }
      ]);
      (mockPreviewOrgStore.exists as jest.Mock).mockResolvedValue(true);
      (mockPreviewOrgStore.delete as jest.Mock).mockResolvedValue(undefined);

      const manager = makeManager();
      await manager.deleteCurrentPreviewOrg();

      expect(mockPreviewOrgStore.delete).toHaveBeenCalledWith('00Dprv000000000AAA');
    });

    it('exits when no default source org', async () => {
      (mockSourceOrgResolver.getDefaultSourceOrg as jest.Mock).mockResolvedValue(undefined);

      const manager = makeManager();
      await expect(manager.deleteCurrentPreviewOrg()).resolves.toBeUndefined();
      expect(mockPreviewOrgStore.delete).not.toHaveBeenCalled();
    });
  });

  describe('deleteAllPreviewOrgs', () => {
    it('deletes all preview orgs', async () => {
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([
        { orgId: '00Dprv000000000AAA', sourceOrgId: '00Dsrc000000000AAA' },
        { orgId: '00Dprv000000001AAA', sourceOrgId: '00Dsrc000000001AAA' }
      ]);
      (mockPreviewOrgStore.exists as jest.Mock).mockResolvedValue(true);
      (mockPreviewOrgStore.delete as jest.Mock).mockResolvedValue(undefined);

      const manager = makeManager();
      await manager.deleteAllPreviewOrgs();

      expect(mockPreviewOrgStore.delete).toHaveBeenCalledTimes(2);
    });

    it('exits when no preview orgs found', async () => {
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([]);

      const manager = makeManager();
      await expect(manager.deleteAllPreviewOrgs()).resolves.toBeUndefined();
      expect(mockPreviewOrgStore.delete).not.toHaveBeenCalled();
    });
  });

  describe('markPreviewOrgDirty', () => {
    it('marks preview org dirty', async () => {
      (mockSourceOrgResolver.getDefaultSourceOrg as jest.Mock).mockResolvedValue(mockSourceOrgInfo);
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([
        { orgId: '00Dprv000000000AAA', sourceOrgId: '00Dsrc000000000AAA' }
      ]);
      (mockPreviewOrgStore.save as jest.Mock).mockResolvedValue(undefined);

      const manager = makeManager();
      await manager.markPreviewOrgDirty();

      expect(mockPreviewOrgStore.save).toHaveBeenCalledWith(
        '00Dprv000000000AAA',
        expect.objectContaining({ isDeploymentDone: false, isDirty: true })
      );
    });

    it('exits when no current preview org', async () => {
      (mockSourceOrgResolver.getDefaultSourceOrg as jest.Mock).mockResolvedValue(mockSourceOrgInfo);
      (mockPreviewOrgStore.list as jest.Mock).mockResolvedValue([]);

      const manager = makeManager();
      await expect(manager.markPreviewOrgDirty()).resolves.toBeUndefined();
      expect(mockPreviewOrgStore.save).not.toHaveBeenCalled();
    });
  });
});
