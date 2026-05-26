import { PluginManager } from '@salesforce/metadata-preview-core';
import { ILogger } from '@salesforce/metadata-preview-core';

jest.mock('@salesforce/metadata-preview-core', () => ({
  PluginManager: jest.requireActual('@salesforce/metadata-preview-core').PluginManager
}));

// Mock the internal plugins module that PluginManager uses
jest.mock('@salesforce/metadata-preview-core/src/plugins', () => ({
  getAllPlugins: jest.fn().mockReturnValue([])
}));

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const createPlugin = (id: string, patterns: string[]) =>
  ({
    metadata: { id, name: id, version: '1.0.0', author: 'Test', filePatterns: patterns },
    getMetadataUIURL: jest.fn()
  }) as any;

describe('PluginManager', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('starts with no plugins before loadPlugins', () => {
    const manager = new PluginManager(mockLogger);
    expect(manager.getPlugins()).toEqual([]);
  });

  it('registers a single plugin', () => {
    const manager = new PluginManager(mockLogger);
    const plugin = createPlugin('salesforce.permissionset', ['**/*.permissionset-meta.xml']);

    manager.registerPlugin(plugin);

    expect(manager.getPlugin('salesforce.permissionset')).toBe(plugin);
    expect(manager.getPlugins()).toEqual([plugin]);
  });

  it('registers multiple plugins', () => {
    const manager = new PluginManager(mockLogger);
    const pluginA = createPlugin('a', ['**/*.a']);
    const pluginB = createPlugin('b', ['**/*.b']);

    manager.registerPlugins([pluginA, pluginB]);

    expect(manager.getPlugins()).toEqual([pluginA, pluginB]);
  });

  it('returns the first matching plugin for file path', () => {
    const manager = new PluginManager(mockLogger);
    const apexPlugin = createPlugin('salesforce.apex', ['**/*.cls']);
    const genericPlugin = createPlugin('salesforce.generic', ['**/*']);
    manager.registerPlugins([apexPlugin, genericPlugin]);

    const match = manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls');

    expect(match).toBe(apexPlugin);
  });

  it('returns undefined when no plugin pattern matches', () => {
    const manager = new PluginManager(mockLogger);
    manager.registerPlugin(createPlugin('salesforce.flow', ['**/*.flow-meta.xml']));

    const match = manager.findPluginForFile('/force-app/main/default/classes/MyClass.cls');

    expect(match).toBeUndefined();
  });
});
