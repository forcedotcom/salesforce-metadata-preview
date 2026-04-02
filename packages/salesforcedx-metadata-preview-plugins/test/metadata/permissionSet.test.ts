import { PermissionSetMetadata } from '../../src/metadata/permissionSet';
import { OrgUtils, Logger } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';

describe('PermissionSetMetadata', () => {
  let plugin: PermissionSetMetadata;
  let mockOrgUtils: OrgUtils;
  let mockOutputChannel: any;

  beforeEach(() => {
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };
    Logger.initializeOutputChannel(mockOutputChannel);

    plugin = new PermissionSetMetadata();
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
        id: 'salesforce.permissionset',
        name: 'Permission Set',
        version: '1.0.0',
        description: 'Preview Permission Set in Setup',
        author: 'Salesforce',
        filePatterns: ['**/*.permissionset-meta.xml'],
        supportsPreviewInIDE: false,
        assignPermsets: false
      });
    });

    it('should have readonly metadata', () => {
      const originalMetadata = plugin.metadata;
      expect(plugin.metadata).toBe(originalMetadata);
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL for valid permission set', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0PS000000000001AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/permissionsets/TestPermSet.permissionset-meta.xml'
      );

      expect(url).toBe('/lightning/setup/PermSets/page?address=%2F0PS000000000001AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM PermissionSet WHERE Name = 'TestPermSet'",
        { tooling: false }
      );
    });

    it('should handle permission sets with underscores', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0PS000000000002AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/permissionsets/Test_Perm_Set.permissionset-meta.xml'
      );

      expect(url).toBe('/lightning/setup/PermSets/page?address=%2F0PS000000000002AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM PermissionSet WHERE Name = 'Test_Perm_Set'",
        { tooling: false }
      );
    });

    it('should escape single quotes in permission set name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0PS000000000003AAA'
      });

      await plugin.getMetadataUIURL(
        mockOrgUtils,
        "/force-app/main/default/permissionsets/Test'Set.permissionset-meta.xml"
      );

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM PermissionSet WHERE Name = 'Test\\'Set'",
        { tooling: false }
      );
    });

    it('should throw error when permission set is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/permissionsets/NonExistent.permissionset-meta.xml'
        )
      ).rejects.toThrow("Permission Set 'NonExistent' not found in org");
    });

    it('should throw error when query fails', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/permissionsets/TestPermSet.permissionset-meta.xml'
        )
      ).rejects.toThrow("Permission Set 'TestPermSet' not found in org");
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "Permission Set 'path.txt' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0PS000000000004AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/permissionsets/admin/SuperUser.permissionset-meta.xml'
      );

      expect(url).toBe('/lightning/setup/PermSets/page?address=%2F0PS000000000004AAA');
    });

    it('should handle Windows-style file paths', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0PS000000000005AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        'force-app/main/default/permissionsets/Test.permissionset-meta.xml'
      );

      expect(url).toBe('/lightning/setup/PermSets/page?address=%2F0PS000000000005AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith("SELECT Id FROM PermissionSet WHERE Name = 'Test'", {
        tooling: false
      });
    });

    it('should handle permission set query returning null Id', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ Id: null });

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/permissionsets/TestPermSet.permissionset-meta.xml'
        )
      ).rejects.toThrow("Permission Set 'TestPermSet' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine permission set name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '.permissionset-meta.xml')).rejects.toThrow(
        'Unable to determine permission set name from file path'
      );
    });
  });
});
