import { PreviewPlugin } from '../../../src/sdk/plugins/previewPlugin';
import { PluginMetadata } from '../../../src/sdk/plugins/pluginMetadata';
import { PluginOrgContext } from '../../../src/sdk/utils/orgUtils';

const makeOrgContext = (): PluginOrgContext => ({
  querySingleRecord: jest.fn()
});

describe('PreviewPlugin', () => {
  describe('interface structure', () => {
    it('should allow implementing a basic preview plugin', () => {
      const mockOrgContext = makeOrgContext();

      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test']
      };

      const plugin: PreviewPlugin = {
        metadata,
        getMetadataUIURL: async (_orgContext: PluginOrgContext, _filePath: string) => {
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
        filePatterns: ['*.test']
      };

      const plugin: PreviewPlugin = {
        metadata,
        getMetadataUIURL: async () => '/test'
      };

      expect(plugin.metadata).toBe(metadata);
    });
  });

  describe('getMetadataUIURL', () => {
    let mockOrgContext: PluginOrgContext;

    beforeEach(() => {
      mockOrgContext = makeOrgContext();
    });

    it('should return a URL string', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test']
        },
        getMetadataUIURL: async () => '/lightning/setup/ObjectManager/CustomObject/view'
      };

      const url = await plugin.getMetadataUIURL(mockOrgContext, '/path/to/file.test');
      expect(typeof url).toBe('string');
      expect(url).toBe('/lightning/setup/ObjectManager/CustomObject/view');
    });

    it('should receive orgContext parameter', async () => {
      const getMetadataUIURL = jest.fn().mockResolvedValue('/test/url');

      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test']
        },
        getMetadataUIURL
      };

      await plugin.getMetadataUIURL(mockOrgContext, '/path/to/file.test');

      expect(getMetadataUIURL).toHaveBeenCalledWith(mockOrgContext, '/path/to/file.test');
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
          filePatterns: ['*.test']
        },
        getMetadataUIURL
      };

      const testPath = '/workspace/force-app/main/default/objects/Account.object-meta.xml';
      await plugin.getMetadataUIURL(mockOrgContext, testPath);

      expect(getMetadataUIURL).toHaveBeenCalledWith(mockOrgContext, testPath);
    });

    it('should return a Promise', () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test']
        },
        getMetadataUIURL: async () => '/test/url'
      };

      const result = plugin.getMetadataUIURL(mockOrgContext, '/path/to/file.test');
      expect(result).toBeInstanceOf(Promise);
    });

    it('should allow using orgContext methods within implementation', async () => {
      const mockQueryResult = { Id: '001xx000003DGb2AAG', DurableId: 'Account' };
      (mockOrgContext.querySingleRecord as jest.Mock).mockResolvedValue(mockQueryResult);

      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test']
        },
        getMetadataUIURL: async (orgContext, _filePath) => {
          const record = await orgContext.querySingleRecord(
            "SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
            { tooling: true }
          );
          return `/lightning/setup/ObjectManager/${record.Id}/view`;
        }
      };

      const url = await plugin.getMetadataUIURL(mockOrgContext, '/path/to/Account.object-meta.xml');

      expect(mockOrgContext.querySingleRecord).toHaveBeenCalled();
      expect(url).toBe('/lightning/setup/ObjectManager/001xx000003DGb2AAG/view');
    });

    it('should handle errors thrown during URL generation', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['*.test']
        },
        getMetadataUIURL: async () => {
          throw new Error('Failed to generate URL');
        }
      };

      await expect(plugin.getMetadataUIURL(mockOrgContext, '/path/to/file.test')).rejects.toThrow(
        'Failed to generate URL'
      );
    });
  });

  describe('real-world plugin implementations', () => {
    let mockOrgContext: PluginOrgContext;

    beforeEach(() => {
      mockOrgContext = makeOrgContext();
    });

    it('should implement a custom object plugin', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'salesforce.customobject',
          name: 'Custom Object Preview',
          version: '1.0.0',
          author: 'Salesforce',
          filePatterns: ['**/*.object-meta.xml']
        },
        getMetadataUIURL: async (orgContext, filePath) => {
          const match = filePath.match(/\/(\w+)\.object-meta\.xml$/);
          const objectName = match ? match[1] : 'Unknown';
          const result = await orgContext.querySingleRecord<any>(
            `SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = '${objectName}'`,
            { tooling: true }
          );
          return `/lightning/setup/ObjectManager/${result.Id}/Details/view`;
        }
      };

      (mockOrgContext.querySingleRecord as jest.Mock).mockResolvedValue({
        Id: '001xx000003DGb2AAG',
        DurableId: 'Account'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgContext,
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
          assignPermsets: true
        },
        getMetadataUIURL: async (orgContext, filePath) => {
          const match = filePath.match(/\/(\w+)\.permissionset-meta\.xml$/);
          const permSetName = match ? match[1] : 'Unknown';
          const result = await orgContext.querySingleRecord<any>(
            `SELECT Id FROM PermissionSet WHERE Name = '${permSetName}'`,
            { tooling: false }
          );
          return `/lightning/setup/PermSets/page?address=%2F${result.Id}%3Fs%3DPermissionSetDetail`;
        }
      };

      (mockOrgContext.querySingleRecord as jest.Mock).mockResolvedValue({ Id: '0PS000000000001AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgContext,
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
          filePatterns: ['**/*.flow-meta.xml']
        },
        getMetadataUIURL: async (orgContext, filePath) => {
          const match = filePath.match(/\/(\w+)\.flow-meta\.xml$/);
          const flowName = match ? match[1] : 'Unknown';
          const result = await orgContext.querySingleRecord<any>(
            `SELECT Id, DurableId FROM FlowDefinition WHERE ApiName = '${flowName}'`,
            { tooling: true }
          );
          return `/lightning/setup/Flows/page?address=%2F${result.Id}`;
        }
      };

      (mockOrgContext.querySingleRecord as jest.Mock).mockResolvedValue({
        Id: '301xx000000000001',
        DurableId: 'MyFlow'
      });

      const url = await plugin.getMetadataUIURL(mockOrgContext, '/force-app/main/default/flows/MyFlow.flow-meta.xml');

      expect(url).toBe('/lightning/setup/Flows/page?address=%2F301xx000000000001');
    });
  });

  describe('plugin with complex logic', () => {
    let mockOrgContext: PluginOrgContext;

    beforeEach(() => {
      mockOrgContext = makeOrgContext();
    });

    it('should handle conditional logic based on file path', async () => {
      const plugin: PreviewPlugin = {
        metadata: {
          id: 'test.conditional',
          name: 'Conditional Plugin',
          version: '1.0.0',
          author: 'Test Team',
          filePatterns: ['**/*.object-meta.xml', '**/*.field-meta.xml']
        },
        getMetadataUIURL: async (_orgContext, filePath) => {
          if (filePath.endsWith('.object-meta.xml')) return '/lightning/setup/ObjectManager/view';
          if (filePath.endsWith('.field-meta.xml')) return '/lightning/setup/FieldManager/view';
          return '/lightning/setup/Home/home';
        }
      };

      const objectUrl = await plugin.getMetadataUIURL(mockOrgContext, '/path/Account.object-meta.xml');
      const fieldUrl = await plugin.getMetadataUIURL(mockOrgContext, '/path/Account.field-meta.xml');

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
          filePatterns: ['*.test']
        },
        getMetadataUIURL: async (orgContext, _filePath) => {
          const entityResult = await orgContext.querySingleRecord(
            "SELECT Id FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
            { tooling: true }
          );
          const fieldResult = await orgContext.querySingleRecord(
            "SELECT Id FROM FieldDefinition WHERE EntityDefinitionId = 'Account'",
            { tooling: true }
          );
          return `/lightning/setup/ObjectManager/${entityResult.Id}/FieldsAndRelationships/${fieldResult.Id}/view`;
        }
      };

      (mockOrgContext.querySingleRecord as jest.Mock)
        .mockResolvedValueOnce({ Id: '001xx000003DGb2AAG' })
        .mockResolvedValueOnce({ Id: '00Nxx000000001AEAQ' });

      const url = await plugin.getMetadataUIURL(mockOrgContext, '/path/to/file.test');

      expect(mockOrgContext.querySingleRecord).toHaveBeenCalledTimes(2);
      expect(url).toBe(
        '/lightning/setup/ObjectManager/001xx000003DGb2AAG/FieldsAndRelationships/00Nxx000000001AEAQ/view'
      );
    });
  });
});
