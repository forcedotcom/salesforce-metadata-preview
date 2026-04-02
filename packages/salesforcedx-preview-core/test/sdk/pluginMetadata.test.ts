import { PluginMetadata } from '../../src/sdk/pluginMetadata';

describe('PluginMetadata', () => {
  describe('interface structure', () => {
    it('should allow creating a complete metadata object with all required fields', () => {
      const metadata: PluginMetadata = {
        id: 'salesforce.customobject',
        name: 'Custom Object Previewer',
        version: '1.0.0',
        author: 'Salesforce',
        filePatterns: ['**/*.object-meta.xml'],
        supportsPreviewInIDE: true
      };

      expect(metadata.id).toBe('salesforce.customobject');
      expect(metadata.name).toBe('Custom Object Previewer');
      expect(metadata.version).toBe('1.0.0');
      expect(metadata.author).toBe('Salesforce');
      expect(metadata.filePatterns).toEqual(['**/*.object-meta.xml']);
      expect(metadata.supportsPreviewInIDE).toBe(true);
    });

    it('should allow creating metadata without optional description', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '0.1.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: false
      };

      expect(metadata.description).toBeUndefined();
    });

    it('should allow creating metadata with description', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '0.1.0',
        description: 'A test plugin for demonstration',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      expect(metadata.description).toBe('A test plugin for demonstration');
    });

    it('should allow creating metadata without optional assignPermsets', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      expect(metadata.assignPermsets).toBeUndefined();
    });

    it('should allow creating metadata with assignPermsets set to true', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true,
        assignPermsets: true
      };

      expect(metadata.assignPermsets).toBe(true);
    });

    it('should allow creating metadata with assignPermsets set to false', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true,
        assignPermsets: false
      };

      expect(metadata.assignPermsets).toBe(false);
    });
  });

  describe('filePatterns', () => {
    it('should support single file pattern', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.object-meta.xml'],
        supportsPreviewInIDE: true
      };

      expect(metadata.filePatterns).toHaveLength(1);
      expect(metadata.filePatterns[0]).toBe('*.object-meta.xml');
    });

    it('should support multiple file patterns', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.object-meta.xml', '*.field-meta.xml', '*.permissionset-meta.xml'],
        supportsPreviewInIDE: true
      };

      expect(metadata.filePatterns).toHaveLength(3);
      expect(metadata.filePatterns).toContain('*.object-meta.xml');
      expect(metadata.filePatterns).toContain('*.field-meta.xml');
      expect(metadata.filePatterns).toContain('*.permissionset-meta.xml');
    });

    it('should support glob patterns', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['**/objects/**/*.xml', 'force-app/main/default/objects/**/*.object-meta.xml'],
        supportsPreviewInIDE: true
      };

      expect(metadata.filePatterns).toHaveLength(2);
      expect(metadata.filePatterns[0]).toContain('**/objects/**/*.xml');
    });

    it('should support empty file patterns array', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: [],
        supportsPreviewInIDE: true
      };

      expect(metadata.filePatterns).toHaveLength(0);
    });
  });

  describe('version', () => {
    it('should support semantic versioning format', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.2.3',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      expect(metadata.version).toBe('1.2.3');
    });

    it('should support pre-release versions', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0-alpha.1',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      expect(metadata.version).toBe('1.0.0-alpha.1');
    });

    it('should support build metadata in version', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0+20230101',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      expect(metadata.version).toBe('1.0.0+20230101');
    });
  });

  describe('id', () => {
    it('should support namespace-style IDs', () => {
      const metadata: PluginMetadata = {
        id: 'com.salesforce.object-preview',
        name: 'Object Preview',
        version: '1.0.0',
        author: 'Salesforce',
        filePatterns: ['*.object'],
        supportsPreviewInIDE: true
      };

      expect(metadata.id).toBe('com.salesforce.object-preview');
    });

    it('should support simple IDs', () => {
      const metadata: PluginMetadata = {
        id: 'object-preview',
        name: 'Object Preview',
        version: '1.0.0',
        author: 'Salesforce',
        filePatterns: ['*.object'],
        supportsPreviewInIDE: true
      };

      expect(metadata.id).toBe('object-preview');
    });
  });

  describe('supportsPreviewInIDE', () => {
    it('should support IDE preview when set to true', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: true
      };

      expect(metadata.supportsPreviewInIDE).toBe(true);
    });

    it('should not support IDE preview when set to false', () => {
      const metadata: PluginMetadata = {
        id: 'test.plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        author: 'Test Team',
        filePatterns: ['*.test'],
        supportsPreviewInIDE: false
      };

      expect(metadata.supportsPreviewInIDE).toBe(false);
    });
  });

  describe('real-world plugin examples', () => {
    it('should support custom object plugin metadata', () => {
      const metadata: PluginMetadata = {
        id: 'salesforce.customobject',
        name: 'Custom Object Preview',
        version: '1.0.0',
        description: 'Preview Salesforce custom objects in the browser',
        author: 'Salesforce',
        filePatterns: ['**/*.object-meta.xml'],
        supportsPreviewInIDE: true,
        assignPermsets: false
      };

      expect(metadata).toBeDefined();
      expect(metadata.id).toBe('salesforce.customobject');
      expect(metadata.supportsPreviewInIDE).toBe(true);
      expect(metadata.assignPermsets).toBe(false);
    });

    it('should support permission set plugin metadata', () => {
      const metadata: PluginMetadata = {
        id: 'salesforce.permissionset',
        name: 'Permission Set Preview',
        version: '2.1.0',
        description: 'Preview Salesforce permission sets with automatic assignment',
        author: 'Salesforce',
        filePatterns: ['**/*.permissionset-meta.xml'],
        supportsPreviewInIDE: true,
        assignPermsets: true
      };

      expect(metadata).toBeDefined();
      expect(metadata.id).toBe('salesforce.permissionset');
      expect(metadata.assignPermsets).toBe(true);
    });

    it('should support flow plugin metadata', () => {
      const metadata: PluginMetadata = {
        id: 'salesforce.flow',
        name: 'Flow Preview',
        version: '3.0.0',
        description: 'Preview Salesforce flows and process builders',
        author: 'Salesforce',
        filePatterns: ['**/*.flow-meta.xml', '**/*.workflow-meta.xml'],
        supportsPreviewInIDE: false
      };

      expect(metadata).toBeDefined();
      expect(metadata.filePatterns).toHaveLength(2);
      expect(metadata.supportsPreviewInIDE).toBe(false);
    });
  });

  describe('metadata collections', () => {
    it('should support creating arrays of plugin metadata', () => {
      const plugins: PluginMetadata[] = [
        {
          id: 'plugin1',
          name: 'Plugin 1',
          version: '1.0.0',
          author: 'Team 1',
          filePatterns: ['*.p1'],
          supportsPreviewInIDE: true
        },
        {
          id: 'plugin2',
          name: 'Plugin 2',
          version: '2.0.0',
          author: 'Team 2',
          filePatterns: ['*.p2'],
          supportsPreviewInIDE: false
        }
      ];

      expect(plugins).toHaveLength(2);
      expect(plugins[0].id).toBe('plugin1');
      expect(plugins[1].id).toBe('plugin2');
    });

    it('should support filtering plugins by capabilities', () => {
      const plugins: PluginMetadata[] = [
        {
          id: 'plugin1',
          name: 'Plugin 1',
          version: '1.0.0',
          author: 'Team 1',
          filePatterns: ['*.p1'],
          supportsPreviewInIDE: true
        },
        {
          id: 'plugin2',
          name: 'Plugin 2',
          version: '2.0.0',
          author: 'Team 2',
          filePatterns: ['*.p2'],
          supportsPreviewInIDE: false
        },
        {
          id: 'plugin3',
          name: 'Plugin 3',
          version: '3.0.0',
          author: 'Team 3',
          filePatterns: ['*.p3'],
          supportsPreviewInIDE: true
        }
      ];

      const idePlugins = plugins.filter(p => p.supportsPreviewInIDE);
      expect(idePlugins).toHaveLength(2);
      expect(idePlugins.map(p => p.id)).toEqual(['plugin1', 'plugin3']);
    });
  });
});
