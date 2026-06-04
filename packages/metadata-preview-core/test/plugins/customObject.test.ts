import { CustomObjectMetadata } from '../../src/plugins/customObject';
import { PluginOrgContext } from '../../src/sdk';
import { createStubLogger } from '../helpers/loggerTestUtils';

describe('CustomObjectMetadata', () => {
  let plugin: CustomObjectMetadata;
  let mockOrgUtils: PluginOrgContext;

  beforeEach(() => {
    plugin = new CustomObjectMetadata();
    mockOrgUtils = {
      querySingleRecord: jest.fn(),
      logger: createStubLogger()
    };
  });

  describe('metadata', () => {
    it('should have correct plugin metadata', () => {
      expect(plugin.metadata).toEqual({
        id: 'salesforce.customobject',
        name: 'Custom Object',
        version: '1.0.0',
        description: 'Preview Custom Object in Object Manager',
        author: 'Salesforce',
        filePatterns: ['**/*.object-meta.xml'],
        assignPermsets: false
      });
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL for custom object', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000001AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/objects/MyObject__c.object-meta.xml'
      );

      expect(url).toBe('/lightning/setup/ObjectManager/01I000000000001AAA/Details/view');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM CustomObject WHERE DeveloperName = 'MyObject'",
        {
          tooling: true
        }
      );
    });

    it('should remove __c suffix from object name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000002AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/objects/TestObject__c.object-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM CustomObject WHERE DeveloperName = 'TestObject'",
        {
          tooling: true
        }
      );
    });

    it('should handle object names without __c suffix', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000003AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/objects/StandardObject.object-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM CustomObject WHERE DeveloperName = 'StandardObject'",
        {
          tooling: true
        }
      );
    });

    it('should handle object names with underscores', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000004AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/objects/My_Custom_Object__c.object-meta.xml'
      );

      expect(url).toBe('/lightning/setup/ObjectManager/01I000000000004AAA/Details/view');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM CustomObject WHERE DeveloperName = 'My_Custom_Object'",
        {
          tooling: true
        }
      );
    });

    it('should escape single quotes in object name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000005AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/objects/Test'Object__c.object-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM CustomObject WHERE DeveloperName = 'Test\\'Object'",
        {
          tooling: true
        }
      );
    });

    it('should use tooling API for query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000006AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/objects/TestObject__c.object-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: true });
    });

    it('should throw error when custom object is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/objects/NonExistent__c.object-meta.xml')
      ).rejects.toThrow("Custom Object 'NonExistent' not found in org");
    });

    it('propagates real query failures instead of misreporting them as "not found"', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('INVALID_SESSION_ID'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/objects/TestObject__c.object-meta.xml')
      ).rejects.toThrow('INVALID_SESSION_ID');
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "Custom Object 'path.txt' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '01I000000000007AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/objects/custom/Account__c.object-meta.xml'
      );

      expect(url).toBe('/lightning/setup/ObjectManager/01I000000000007AAA/Details/view');
    });

    it('should handle object query returning null Id', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ Id: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/objects/TestObject__c.object-meta.xml')
      ).rejects.toThrow("Custom Object 'TestObject' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine object name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '.object-meta.xml')).rejects.toThrow(
        'Unable to determine object name from file path'
      );
    });
  });
});
