import { PluginManager } from '../../src/runtime/pluginManager';
import * as plugins from '../../src/plugins';
import { createStubLogger } from '../helpers/loggerTestUtils';

// PluginManager pulls bundled plugins via `getAllPlugins`. Replace just that
// factory; preserve the rest of `../../src/plugins` so any other consumer of
// the module retains real implementations.
jest.mock('../../src/plugins', () => {
  const actual = jest.requireActual('../../src/plugins');
  return { ...actual, getAllPlugins: jest.fn() };
});

describe('PluginManager', () => {
  const mockUIService = {
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn()
  };

  const createPlugin = (id: string, patterns: string[]) =>
    ({
      metadata: {
        id,
        name: id,
        filePatterns: patterns
      },
      getMetadataUIURL: jest.fn()
    }) as any;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads plugins automatically in constructor', () => {
    const pluginList = [
      createPlugin('salesforce.apex', ['**/*.cls']),
      createPlugin('salesforce.flow', ['**/*.flow-meta.xml'])
    ];
    (plugins.getAllPlugins as jest.Mock).mockReturnValue(pluginList);

    const manager = new PluginManager(mockUIService as any, createStubLogger());

    expect(plugins.getAllPlugins).toHaveBeenCalledTimes(1);
    // Auto-loaded plugins are reachable via findPluginForFile.
    expect(manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls')).toBe(pluginList[0]);
    expect(manager.findPluginForFile('/force-app/main/default/flows/MyFlow.flow-meta.xml')).toBe(pluginList[1]);
  });

  it('matches a loaded plugin by its file pattern', () => {
    const plugin = createPlugin('salesforce.permissionset', ['**/*.permissionset-meta.xml']);
    (plugins.getAllPlugins as jest.Mock).mockReturnValue([plugin]);
    const manager = new PluginManager(mockUIService as any, createStubLogger());

    expect(manager.findPluginForFile('/force-app/main/default/permissionsets/My.permissionset-meta.xml')).toBe(plugin);
  });

  it('returns the first matching plugin for a file path (registration order wins)', () => {
    const apexPlugin = createPlugin('salesforce.apex', ['**/*.cls']);
    const genericPlugin = createPlugin('salesforce.generic', ['**/*']);
    (plugins.getAllPlugins as jest.Mock).mockReturnValue([apexPlugin, genericPlugin]);
    const manager = new PluginManager(mockUIService as any, createStubLogger());

    const match = manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls');

    expect(match).toBe(apexPlugin);
  });

  it('returns undefined when no plugin pattern matches', () => {
    (plugins.getAllPlugins as jest.Mock).mockReturnValue([createPlugin('salesforce.flow', ['**/*.flow-meta.xml'])]);
    const manager = new PluginManager(mockUIService as any, createStubLogger());

    const match = manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls');

    expect(match).toBeUndefined();
  });

  it('getPluginById returns the registered plugin, undefined for an unknown id', () => {
    const flow = createPlugin('salesforce.flow', ['**/*.flow-meta.xml']);
    (plugins.getAllPlugins as jest.Mock).mockReturnValue([flow]);
    const manager = new PluginManager(mockUIService as any, createStubLogger());

    expect(manager.getPluginById('salesforce.flow')).toBe(flow);
    expect(manager.getPluginById('salesforce.does-not-exist')).toBeUndefined();
  });

  describe('with the real bundled registry', () => {
    // Use the ACTUAL getAllPlugins so the home plugin's empty-filePatterns
    // invariant is verified end-to-end against the real glob matcher.
    beforeEach(() => {
      const actual = jest.requireActual('../../src/plugins');
      (plugins.getAllPlugins as jest.Mock).mockImplementation(actual.getAllPlugins);
    });

    it('the home plugin (salesforce.home) NEVER matches an arbitrary file via findPluginForFile', () => {
      const manager = new PluginManager(mockUIService as any, createStubLogger());
      // The home plugin exists in the registry…
      expect(manager.getPluginById('salesforce.home')).toBeDefined();
      // …but its empty filePatterns mean no file path ever resolves to it.
      for (const p of [
        '/any/file.cls',
        '/force-app/main/default/pages/home.flexipage-meta.xml',
        '/README.md',
        '/lightning/page/home'
      ]) {
        const match = manager.findPluginForFile(p);
        expect(match?.metadata.id).not.toBe('salesforce.home');
      }
    });

    it('a real metadata glob still resolves its plugin (regression guard)', () => {
      const manager = new PluginManager(mockUIService as any, createStubLogger());
      const match = manager.findPluginForFile('/force-app/main/default/pages/Home.flexipage-meta.xml');
      expect(match?.metadata.id).toBe('salesforce.flexipage');
    });
  });
});
