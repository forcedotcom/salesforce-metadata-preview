import { ApexClassMetadata } from '../../src/metadata/apexClass';
import { OrgUtils, Logger } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';

describe('ApexClassMetadata', () => {
  let plugin: ApexClassMetadata;
  let mockOrgUtils: OrgUtils;
  let mockOutputChannel: any;

  beforeEach(() => {
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };
    Logger.initializeOutputChannel(mockOutputChannel);

    plugin = new ApexClassMetadata();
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
        id: 'salesforce.apexclass',
        name: 'Apex Class',
        version: '1.0.0',
        description: 'Preview Apex Class in Setup',
        author: 'Salesforce',
        filePatterns: ['**/*.cls'],
        supportsPreviewInIDE: false,
        assignPermsets: false
      });
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL for valid apex class', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01p000000000001AAA'
      });

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/classes/TestController.cls');

      expect(url).toBe('/lightning/setup/ApexClasses/page?address=%2F01p000000000001AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM ApexClass WHERE Name = 'TestController'",
        {
          tooling: true
        }
      );
    });

    it('should handle classes with underscores', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01p000000000002AAA'
      });

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/classes/Test_Helper_Class.cls');

      expect(url).toBe('/lightning/setup/ApexClasses/page?address=%2F01p000000000002AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM ApexClass WHERE Name = 'Test_Helper_Class'",
        {
          tooling: true
        }
      );
    });

    it('should escape single quotes in class name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01p000000000003AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/classes/Test'Class.cls");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM ApexClass WHERE Name = 'Test\\'Class'",
        {
          tooling: true
        }
      );
    });

    it('should use tooling API for query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01p000000000004AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/classes/TestClass.cls');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: true });
    });

    it('should throw error when apex class is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/classes/NonExistent.cls')
      ).rejects.toThrow("Apex Class 'NonExistent' not found in org");
    });

    it('should throw error when query fails', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/classes/TestClass.cls')
      ).rejects.toThrow("Apex Class 'TestClass' not found in org");
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "Apex Class 'path.txt' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01p000000000005AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/classes/controllers/AccountController.cls'
      );

      expect(url).toBe('/lightning/setup/ApexClasses/page?address=%2F01p000000000005AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM ApexClass WHERE Name = 'AccountController'",
        {
          tooling: true
        }
      );
    });

    it('should handle class query returning null Id', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ Id: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/classes/TestClass.cls')
      ).rejects.toThrow("Apex Class 'TestClass' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine class name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '.cls')).rejects.toThrow(
        'Unable to determine class name from file path'
      );
    });
  });
});
