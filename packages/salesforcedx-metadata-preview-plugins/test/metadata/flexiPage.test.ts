import { FlexiPageMetadata } from '../../src/metadata/flexiPage';
import { OrgUtils, Logger } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';

describe('FlexiPageMetadata', () => {
  let plugin: FlexiPageMetadata;
  let mockOrgUtils: OrgUtils;
  let mockOutputChannel: any;

  beforeEach(() => {
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };
    Logger.initializeOutputChannel(mockOutputChannel);

    plugin = new FlexiPageMetadata();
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
        id: 'salesforce.flexipage',
        name: 'Lightning Page',
        version: '1.0.0',
        description: 'Preview Lightning Page in Lightning App Builder',
        author: 'Salesforce',
        filePatterns: ['**/*.flexipage-meta.xml'],
        supportsPreviewInIDE: false,
        assignPermsets: false
      });
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL for valid lightning page', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0M0xx000000000001'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/flexipages/AccountRecordPage.flexipage-meta.xml'
      );

      expect(url).toBe('/visualEditor/appBuilder.app?pageId=0M0xx000000000001');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM FlexiPage WHERE DeveloperName='AccountRecordPage'",
        {
          tooling: true
        }
      );
    });

    it('should handle pages with underscores', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0M0xx000000000002'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/flexipages/Account_Record_Page.flexipage-meta.xml'
      );

      expect(url).toBe('/visualEditor/appBuilder.app?pageId=0M0xx000000000002');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM FlexiPage WHERE DeveloperName='Account_Record_Page'",
        {
          tooling: true
        }
      );
    });

    it('should escape single quotes in page name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0M0xx000000000003'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/flexipages/Test'Page.flexipage-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM FlexiPage WHERE DeveloperName='Test\\'Page'",
        {
          tooling: true
        }
      );
    });

    it('should use tooling API for query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0M0xx000000000004'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flexipages/TestPage.flexipage-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: true });
    });

    it('should throw error when lightning page is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flexipages/NonExistent.flexipage-meta.xml')
      ).rejects.toThrow("Lightning Page 'NonExistent' not found in org");
    });

    it('should throw error when query fails', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flexipages/TestPage.flexipage-meta.xml')
      ).rejects.toThrow("Lightning Page 'TestPage' not found in org");
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "Lightning Page 'path.txt' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0M0xx000000000005'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/flexipages/record/AccountPage.flexipage-meta.xml'
      );

      expect(url).toBe('/visualEditor/appBuilder.app?pageId=0M0xx000000000005');
    });

    it('should handle page query returning null Id', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ Id: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flexipages/TestPage.flexipage-meta.xml')
      ).rejects.toThrow("Lightning Page 'TestPage' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine page name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '.flexipage-meta.xml')).rejects.toThrow(
        'Unable to determine page name from file path'
      );
    });
  });
});
