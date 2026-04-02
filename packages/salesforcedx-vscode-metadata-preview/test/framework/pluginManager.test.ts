import { PluginManager } from '../../src/framework/pluginManager';
import { getAllPlugins } from '@salesforce/salesforcedx-metadata-preview-plugins';

jest.mock('@salesforce/salesforcedx-preview-core', () => ({
  Logger: class {
    info = jest.fn();
    debug = jest.fn();
    warn = jest.fn();
    error = jest.fn();
  }
}));

jest.mock('@salesforce/salesforcedx-metadata-preview-plugins', () => ({
  getAllPlugins: jest.fn()
}));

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
    const plugins = [
      createPlugin('salesforce.apex', ['**/*.cls']),
      createPlugin('salesforce.flow', ['**/*.flow-meta.xml'])
    ];
    (getAllPlugins as jest.Mock).mockReturnValue(plugins);

    const manager = new PluginManager(mockUIService as any);

    expect(getAllPlugins).toHaveBeenCalledTimes(1);
    expect(manager.getPlugins()).toEqual(plugins);
    expect(manager.getPlugin('salesforce.apex')).toBe(plugins[0]);
    expect(manager.getPlugin('salesforce.flow')).toBe(plugins[1]);
  });

  it('registers a single plugin', () => {
    (getAllPlugins as jest.Mock).mockReturnValue([]);
    const manager = new PluginManager(mockUIService as any);
    const plugin = createPlugin('salesforce.permissionset', ['**/*.permissionset-meta.xml']);

    manager.registerPlugin(plugin);

    expect(manager.getPlugin('salesforce.permissionset')).toBe(plugin);
    expect(manager.getPlugins()).toEqual([plugin]);
  });

  it('registers multiple plugins', () => {
    (getAllPlugins as jest.Mock).mockReturnValue([]);
    const manager = new PluginManager(mockUIService as any);
    const pluginA = createPlugin('a', ['**/*.a']);
    const pluginB = createPlugin('b', ['**/*.b']);

    manager.registerPlugins([pluginA, pluginB]);

    expect(manager.getPlugins()).toEqual([pluginA, pluginB]);
  });

  it('returns the first matching plugin for file path', () => {
    (getAllPlugins as jest.Mock).mockReturnValue([]);
    const manager = new PluginManager(mockUIService as any);
    const apexPlugin = createPlugin('salesforce.apex', ['**/*.cls']);
    const genericPlugin = createPlugin('salesforce.generic', ['**/*']);
    manager.registerPlugins([apexPlugin, genericPlugin]);

    const match = manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls');

    expect(match).toBe(apexPlugin);
  });

  it('returns undefined when no plugin pattern matches', () => {
    (getAllPlugins as jest.Mock).mockReturnValue([]);
    const manager = new PluginManager(mockUIService as any);
    manager.registerPlugin(createPlugin('salesforce.flow', ['**/*.flow-meta.xml']));

    const match = manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls');

    expect(match).toBeUndefined();
  });
});
