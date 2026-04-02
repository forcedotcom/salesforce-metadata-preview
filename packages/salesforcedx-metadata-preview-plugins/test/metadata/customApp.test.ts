import { CustomAppMetadata } from '../../src/metadata/customApp';
import { OrgUtils, Logger } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';

describe('CustomAppMetadata', () => {
  let plugin: CustomAppMetadata;
  let mockOrgUtils: OrgUtils;
  let mockOutputChannel: any;

  beforeEach(() => {
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };
    Logger.initializeOutputChannel(mockOutputChannel);

    plugin = new CustomAppMetadata();
    mockOrgUtils = {
      org: {} as Org,
      uiService: {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      },
      querySingleRecord: jest.fn(),
      openOrgUI: jest.fn()
    };
  });

  afterEach(() => {
    Logger.disposeOutputChannel();
  });

  describe('metadata', () => {
    it('should have correct plugin metadata', () => {
      expect(plugin.metadata).toEqual({
        id: 'salesforce.customApplication',
        name: 'Custom Application',
        version: '1.0.0',
        description: 'Preview and manage Salesforce Custom Applications',
        author: 'Salesforce',
        filePatterns: ['**/*.app-meta.xml'],
        supportsPreviewInIDE: false,
        assignPermsets: true
      });
    });

    it('should have assignPermsets set to true', () => {
      expect(plugin.metadata.assignPermsets).toBe(true);
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL when found by DeveloperName', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ DurableId: '06m000000000001AAA' })
        .mockResolvedValueOnce(undefined);

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000001AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE 'MyApp'",
        {
          tooling: false
        }
      );
    });

    it('should generate correct URL when found by Label', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ DurableId: '06m000000000002AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/SalesApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000002AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE 'SalesApp'",
        {
          tooling: false
        }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE Label LIKE 'SalesApp'",
        {
          tooling: false
        }
      );
    });

    it('should try DeveloperName query first, then Label query', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ DurableId: '06m000000000003AAA' });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        1,
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE 'TestApp'",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        2,
        "SELECT DurableId FROM AppDefinition WHERE Label LIKE 'TestApp'",
        { tooling: false }
      );
    });

    it('should escape single quotes in app name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000004AAA' });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/applications/Test'App.app-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE 'Test\\'App'",
        {
          tooling: false
        }
      );
    });

    it('should use standard API (not tooling) for queries', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000005AAA' });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: false });
    });

    it('should throw error when app is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/NonExistent.app-meta.xml')
      ).rejects.toThrow("App 'NonExistent' not found in org");
    });

    it('should throw error when both queries fail', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should handle query errors gracefully and continue to next query', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockRejectedValueOnce(new Error('First query failed'))
        .mockResolvedValueOnce({ DurableId: '06m000000000006AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/TestApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000006AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "App 'path' not found in org"
      );
    });

    it('should throw error for file path without extension', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/MyApp')).rejects.toThrow(
        "App 'MyApp' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000007AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/custom/SalesApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000007AAA');
    });

    it('should handle app query returning null DurableId', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ DurableId: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should return immediately when DeveloperName query succeeds', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000008AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/QuickApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000008AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(1);
    });

    it('should handle empty result from query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({});

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine app name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/')).rejects.toThrow(
        'Unable to determine app name from file path'
      );
    });
  });
});
