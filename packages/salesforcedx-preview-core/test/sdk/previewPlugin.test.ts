import { PreviewPlugin } from '../../src/sdk/previewPlugin';
import { PluginMetadata } from '../../src/sdk/pluginMetadata';
import { OrgUtils } from '../../src/utils/orgUtils';
import { Org } from '@salesforce/core';

describe('PreviewPlugin', () => {
  describe('interface structure', () => {
    it('should allow implementing a basic preview plugin', () => {
      const mockOrgUtils: OrgUtils = {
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

      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      const plugin: PreviewPlugin = {
        metadata,
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          return '/lightning/setup/TestPage/home';
        }
      };

      expect(plugin.metadata).toBe(metadata);
      expect(plugin.getMetadataUIURL).toBeDefined();
      expect(typeof plugin.getMetadataUIURL).toBe('function');
    });

    it('should enforce readonly metadata property', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      const plugin: PreviewPlugin = {
        metadata,
        getMetadataUIURL: async () => '/test'
      };

      expect(plugin.metadata).toBe(metadata);
      // TypeScript enforces readonly at compile time
      // plugin.metadata = {} // This would be a compile error
    });
  });

  describe('getMetadataUIURL', () => {
    let mockOrgUtils: OrgUtils;

    beforeEach(() => {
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

    it('should return a URL string', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          return '/lightning/setup/ObjectManager/CustomObject/view';
        }
      };

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/path/to/file.test');
      expect(typeof url).toBe('string');
      expect(url).toBe('/lightning/setup/ObjectManager/CustomObject/view');
    });

    it('should receive orgUtils parameter', async () => {
      const getMetadataUIURL = jest.fn().mockResolvedValue('/test/url');

      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL
      };

      await plugin.getMetadataUIURL(mockOrgUtils, '/path/to/file.test');

      expect(getMetadataUIURL).toHaveBeenCalledWith(mockOrgUtils, '/path/to/file.test');
      expect(getMetadataUIURL).toHaveBeenCalledTimes(1);
    });

    it('should receive filePath parameter', async () => {
      const getMetadataUIURL = jest.fn().mockResolvedValue('/test/url');

      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL
      };

      const testPath = '/workspace/force-app/main/default/objects/Account.object-meta.xml';
      await plugin.getMetadataUIURL(mockOrgUtils, testPath);

      expect(getMetadataUIURL).toHaveBeenCalledWith(mockOrgUtils, testPath);
    });

    it('should return a Promise', () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async () => '/test/url'
      };

      const result = plugin.getMetadataUIURL(mockOrgUtils, '/path/to/file.test');
      expect(result).toBeInstanceOf(Promise);
    });

    it('should allow using orgUtils methods within implementation', async () => {
      const mockQueryResult = {
        Id: '001xx000003DGb2AAG',
        DurableId: 'Account'
      };
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(mockQueryResult);

      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          const record = await orgUtils.querySingleRecord(
            "SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
            { tooling: true }
          );
          return `/lightning/setup/ObjectManager/${record.Id}/view`;
        }
      };

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/path/to/Account.object-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalled();
      expect(url).toBe('/lightning/setup/ObjectManager/001xx000003DGb2AAG/view');
    });

    it('should handle errors thrown during URL generation', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async () => {
          throw new Error('Failed to generate URL');
        }
      };

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/path/to/file.test')).rejects.toThrow(
        'Failed to generate URL'
      );
    });
  });

  describe('real-world plugin implementations', () => {
    let mockOrgUtils: OrgUtils;

    beforeEach(() => {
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

    it('should implement a custom object plugin', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'salesforce.customobject',
          name: 'Custom Object Preview',
          version: '1.0.0',
          author: 'Salesforce',
          filePatterns: ['**/*.object-meta.xml'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          // Extract object name from file path
          const match = filePath.match(/\/(\w+)\.object-meta\.xml$/);
          const objectName = match ? match[1] : 'Unknown';

          const result = await orgUtils.querySingleRecord<any>(
            `SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = '${objectName}'`,
            { tooling: true }
          );

          return `/lightning/setup/ObjectManager/${result.Id}/Details/view`;
        }
      };

      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '001xx000003DGb2AAG',
        DurableId: 'Account'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/objects/Account.object-meta.xml'
      );

      expect(url).toBe('/lightning/setup/ObjectManager/001xx000003DGb2AAG/Details/view');
    });

    it('should implement a permission set plugin', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'salesforce.permissionset',
          name: 'Permission Set Preview',
          version: '1.0.0',
          author: 'Salesforce',
          filePatterns: ['**/*.permissionset-meta.xml'],
          supportsPreviewInIDE: true,
          assignPermsets: true
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          const match = filePath.match(/\/(\w+)\.permissionset-meta\.xml$/);
          const permSetName = match ? match[1] : 'Unknown';

          const result = await orgUtils.querySingleRecord<any>(
            `SELECT Id FROM PermissionSet WHERE Name = '${permSetName}'`,
            { tooling: false }
          );

          return `/lightning/setup/PermSets/page?address=%2F${result.Id}%3Fs%3DPermissionSetDetail`;
        }
      };

      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0PS000000000001AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/permissionsets/MyPermSet.permissionset-meta.xml'
      );

      expect(url).toContain('/lightning/setup/PermSets/page');
      expect(url).toContain('0PS000000000001AAA');
    });

    it('should implement a flow plugin', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'salesforce.flow',
          name: 'Flow Preview',
          version: '1.0.0',
          author: 'Salesforce',
          filePatterns: ['**/*.flow-meta.xml'],
          supportsPreviewInIDE: false
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          const match = filePath.match(/\/(\w+)\.flow-meta\.xml$/);
          const flowName = match ? match[1] : 'Unknown';

          const result = await orgUtils.querySingleRecord<any>(
            `SELECT Id, DurableId FROM FlowDefinition WHERE ApiName = '${flowName}'`,
            { tooling: true }
          );

          return `/lightning/setup/Flows/page?address=%2F${result.Id}`;
        }
      };

      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '301xx000000000001',
        DurableId: 'MyFlow'
      });

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flows/MyFlow.flow-meta.xml');

      expect(url).toBe('/lightning/setup/Flows/page?address=%2F301xx000000000001');
    });
  });

  describe('plugin with complex logic', () => {
    let mockOrgUtils: OrgUtils;

    beforeEach(() => {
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

    it('should handle conditional logic based on file path', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.conditional',
          name: 'Conditional Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['**/*.object-meta.xml', '**/*.field-meta.xml'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          if (filePath.endsWith('.object-meta.xml')) {
            return '/lightning/setup/ObjectManager/view';
          } else if (filePath.endsWith('.field-meta.xml')) {
            return '/lightning/setup/FieldManager/view';
          }
          return '/lightning/setup/Home/home';
        }
      };

      const objectUrl = await plugin.getMetadataUIURL(mockOrgUtils, '/path/Account.object-meta.xml');
      const fieldUrl = await plugin.getMetadataUIURL(mockOrgUtils, '/path/Account.field-meta.xml');

      expect(objectUrl).toBe('/lightning/setup/ObjectManager/view');
      expect(fieldUrl).toBe('/lightning/setup/FieldManager/view');
    });

    it('should support async operations with multiple queries', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.complex',
          name: 'Complex Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test'],
          supportsPreviewInIDE: true
        },
        getMetadataUIURL: async (orgUtils: OrgUtils, filePath: string) => {
          const entityResult = await orgUtils.querySingleRecord(
            "SELECT Id FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
            { tooling: true }
          );

          const fieldResult = await orgUtils.querySingleRecord(
            "SELECT Id FROM FieldDefinition WHERE EntityDefinitionId = 'Account'",
            { tooling: true }
          );

          return `/lightning/setup/ObjectManager/${entityResult.Id}/FieldsAndRelationships/${fieldResult.Id}/view`;
        }
      };

      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ Id: '001xx000003DGb2AAG' })
        .mockResolvedValueOnce({ Id: '00Nxx000000001AEAQ' });

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/path/to/file.test');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
      expect(url).toBe(
        '/lightning/setup/ObjectManager/001xx000003DGb2AAG/FieldsAndRelationships/00Nxx000000001AEAQ/view'
      );
    });
  });
});
