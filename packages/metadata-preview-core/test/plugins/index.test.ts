import {
  getAllPlugins,
  CustomAppMetadata,
  FlowMetadata,
  FlexiPageMetadata,
  CustomObjectMetadata,
  ApexClassMetadata,
  BotMetadata,
  PermissionSetMetadata,
  ExperienceSiteMetadata,
  PreviewHomeMetadata
} from '../../src/plugins';
import { PreviewPlugin } from '../../src/sdk';

describe('metadata-preview-core/plugins', () => {
  describe('exports', () => {
    it('should export CustomAppMetadata', () => {
      expect(CustomAppMetadata).toBeDefined();
      const instance = new CustomAppMetadata();
      expect(instance).toBeInstanceOf(CustomAppMetadata);
    });

    it('should export FlowMetadata', () => {
      expect(FlowMetadata).toBeDefined();
      const instance = new FlowMetadata();
      expect(instance).toBeInstanceOf(FlowMetadata);
    });

    it('should export FlexiPageMetadata', () => {
      expect(FlexiPageMetadata).toBeDefined();
      const instance = new FlexiPageMetadata();
      expect(instance).toBeInstanceOf(FlexiPageMetadata);
    });

    it('should export CustomObjectMetadata', () => {
      expect(CustomObjectMetadata).toBeDefined();
      const instance = new CustomObjectMetadata();
      expect(instance).toBeInstanceOf(CustomObjectMetadata);
    });

    it('should export ApexClassMetadata', () => {
      expect(ApexClassMetadata).toBeDefined();
      const instance = new ApexClassMetadata();
      expect(instance).toBeInstanceOf(ApexClassMetadata);
    });

    it('should export BotMetadata (AgentMetadata)', () => {
      expect(BotMetadata).toBeDefined();
      const instance = new BotMetadata();
      expect(instance).toBeInstanceOf(BotMetadata);
    });

    it('should export PermissionSetMetadata', () => {
      expect(PermissionSetMetadata).toBeDefined();
      const instance = new PermissionSetMetadata();
      expect(instance).toBeInstanceOf(PermissionSetMetadata);
    });

    it('should export ExperienceSiteMetadata', () => {
      expect(new ExperienceSiteMetadata()).toBeInstanceOf(ExperienceSiteMetadata);
    });

    it('should export PreviewHomeMetadata', () => {
      expect(PreviewHomeMetadata).toBeDefined();
      const instance = new PreviewHomeMetadata();
      expect(instance).toBeInstanceOf(PreviewHomeMetadata);
    });

    it('should export getAllPlugins function', () => {
      expect(getAllPlugins).toBeDefined();
      expect(typeof getAllPlugins).toBe('function');
    });
  });

  describe('getAllPlugins', () => {
    let plugins: PreviewPlugin[];

    beforeEach(() => {
      plugins = getAllPlugins();
    });

    it('should return an array of plugins', () => {
      expect(Array.isArray(plugins)).toBe(true);
      expect(plugins.length).toBeGreaterThan(0);
    });

    it('should return exactly 9 plugins (eight file-backed + the home plugin)', () => {
      expect(plugins).toHaveLength(9);
    });

    it('should return all plugin instances', () => {
      const pluginIds = plugins.map(p => p.metadata.id);
      expect(pluginIds).toContain('salesforce.customApplication');
      expect(pluginIds).toContain('salesforce.flow');
      expect(pluginIds).toContain('salesforce.flexipage');
      expect(pluginIds).toContain('salesforce.customobject');
      expect(pluginIds).toContain('salesforce.apexclass');
      expect(pluginIds).toContain('salesforce.agent');
      expect(pluginIds).toContain('salesforce.permissionset');
      expect(pluginIds).toContain('salesforce.experiencesite');
      expect(pluginIds).toContain('salesforce.home');
    });

    it('should return the PreviewHomeMetadata instance', () => {
      const homePlugin = plugins.find(p => p.metadata.id === 'salesforce.home');
      expect(homePlugin).toBeDefined();
      expect(homePlugin).toBeInstanceOf(PreviewHomeMetadata);
    });

    it('should return CustomAppMetadata instance', () => {
      const customAppPlugin = plugins.find(p => p.metadata.id === 'salesforce.customApplication');
      expect(customAppPlugin).toBeDefined();
      expect(customAppPlugin).toBeInstanceOf(CustomAppMetadata);
    });

    it('should return FlowMetadata instance', () => {
      const flowPlugin = plugins.find(p => p.metadata.id === 'salesforce.flow');
      expect(flowPlugin).toBeDefined();
      expect(flowPlugin).toBeInstanceOf(FlowMetadata);
    });

    it('should return FlexiPageMetadata instance', () => {
      const flexiPagePlugin = plugins.find(p => p.metadata.id === 'salesforce.flexipage');
      expect(flexiPagePlugin).toBeDefined();
      expect(flexiPagePlugin).toBeInstanceOf(FlexiPageMetadata);
    });

    it('should return CustomObjectMetadata instance', () => {
      const customObjectPlugin = plugins.find(p => p.metadata.id === 'salesforce.customobject');
      expect(customObjectPlugin).toBeDefined();
      expect(customObjectPlugin).toBeInstanceOf(CustomObjectMetadata);
    });

    it('should return ApexClassMetadata instance', () => {
      const apexClassPlugin = plugins.find(p => p.metadata.id === 'salesforce.apexclass');
      expect(apexClassPlugin).toBeDefined();
      expect(apexClassPlugin).toBeInstanceOf(ApexClassMetadata);
    });

    it('should return AgentMetadata (Bot) instance', () => {
      const agentPlugin = plugins.find(p => p.metadata.id === 'salesforce.agent');
      expect(agentPlugin).toBeDefined();
      expect(agentPlugin).toBeInstanceOf(BotMetadata);
    });

    it('should return PermissionSetMetadata instance', () => {
      const permSetPlugin = plugins.find(p => p.metadata.id === 'salesforce.permissionset');
      expect(permSetPlugin).toBeDefined();
      expect(permSetPlugin).toBeInstanceOf(PermissionSetMetadata);
    });

    it('should return plugins with valid metadata', () => {
      plugins.forEach(plugin => {
        expect(plugin.metadata).toBeDefined();
        expect(plugin.metadata.id).toBeDefined();
        expect(plugin.metadata.name).toBeDefined();
        expect(plugin.metadata.version).toBeDefined();
        expect(plugin.metadata.description).toBeDefined();
        expect(plugin.metadata.author).toBeDefined();
        expect(plugin.metadata.filePatterns).toBeDefined();
        expect(Array.isArray(plugin.metadata.filePatterns)).toBe(true);
        // The home plugin's filePatterns is intentionally empty (never matches a
        // file); every file-backed plugin declares at least one pattern.
        if (plugin.metadata.id !== 'salesforce.home') {
          expect(plugin.metadata.filePatterns.length).toBeGreaterThan(0);
        } else {
          expect(plugin.metadata.filePatterns).toEqual([]);
        }
      });
    });

    it('should return plugins with unique IDs', () => {
      const ids = plugins.map(p => p.metadata.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(ids.length);
    });

    it('should return plugins with valid file patterns', () => {
      plugins.forEach(plugin => {
        plugin.metadata.filePatterns.forEach(pattern => {
          expect(typeof pattern).toBe('string');
          expect(pattern.length).toBeGreaterThan(0);
        });
      });
    });

    it('should return plugins implementing PreviewPlugin interface', () => {
      plugins.forEach(plugin => {
        expect(plugin.metadata).toBeDefined();
        expect(plugin.getMetadataUIURL).toBeDefined();
        expect(typeof plugin.getMetadataUIURL).toBe('function');
      });
    });

    it('should return new instances on each call', () => {
      const firstCall = getAllPlugins();
      const secondCall = getAllPlugins();

      expect(firstCall).not.toBe(secondCall);
      expect(firstCall.length).toBe(secondCall.length);

      for (let i = 0; i < firstCall.length; i++) {
        expect(firstCall[i]).not.toBe(secondCall[i]);
        expect(firstCall[i].metadata.id).toBe(secondCall[i].metadata.id);
      }
    });

    it('should return plugins with correct version', () => {
      plugins.forEach(plugin => {
        expect(plugin.metadata.version).toBe('1.0.0');
      });
    });

    it('should return plugins with correct author', () => {
      plugins.forEach(plugin => {
        expect(plugin.metadata.author).toBe('Salesforce');
      });
    });

    it('should include CustomAppMetadata with assignPermsets true', () => {
      const customAppPlugin = plugins.find(p => p.metadata.id === 'salesforce.customApplication');
      expect(customAppPlugin?.metadata.assignPermsets).toBe(true);
    });

    it('should include plugins with assignPermsets false (except CustomApp)', () => {
      const nonCustomAppPlugins = plugins.filter(p => p.metadata.id !== 'salesforce.customApplication');
      nonCustomAppPlugins.forEach(plugin => {
        expect(plugin.metadata.assignPermsets).toBe(false);
      });
    });

    it('should contain expected file patterns for each plugin', () => {
      const filePatternMap: Record<string, string[]> = {
        'salesforce.customApplication': ['**/*.app-meta.xml'],
        'salesforce.flow': ['**/*.flow-meta.xml'],
        'salesforce.flexipage': ['**/*.flexipage-meta.xml'],
        'salesforce.customobject': ['**/*.object-meta.xml'],
        'salesforce.apexclass': ['**/*.cls'],
        'salesforce.agent': ['**/*.bot-meta.xml'],
        'salesforce.permissionset': ['**/*.permissionset-meta.xml'],
        'salesforce.experiencesite': ['**/*.site-meta.xml', '**/*.network-meta.xml'],
        // The home plugin declares no file patterns by design.
        'salesforce.home': []
      };

      plugins.forEach(plugin => {
        const expectedPatterns = filePatternMap[plugin.metadata.id];
        expect(plugin.metadata.filePatterns).toEqual(expectedPatterns);
      });
    });
  });
});
