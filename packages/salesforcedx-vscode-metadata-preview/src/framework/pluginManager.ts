import { PreviewPlugin, Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { minimatch } from 'minimatch';
import { getAllPlugins } from '@salesforce/salesforcedx-metadata-preview-plugins';

export class PluginManager {
  private readonly plugins: Map<string, PreviewPlugin> = new Map();
  private readonly logger: Logger;
  private readonly uiService: UIService;

  constructor(uiService: UIService) {
    this.logger = new Logger('PluginManager');
    this.uiService = uiService;
    // Automatically load all plugins
    this.loadPlugins();
  }

  private loadPlugins(): void {
    this.logger.info('Loading plugins...');
    const plugins = getAllPlugins();
    for (const plugin of plugins) {
      this.registerPlugin(plugin);
    }
    this.logger.info(`Loaded ${plugins.length} plugin(s)`);
  }

  registerPlugin(plugin: PreviewPlugin): void {
    plugin.initialize(this.uiService);
    this.plugins.set(plugin.metadata.id, plugin);
    this.logger.debug(`Registered plugin: ${plugin.metadata.name}`, { id: plugin.metadata.id });
  }

  registerPlugins(plugins: PreviewPlugin[]): void {
    for (const plugin of plugins) {
      this.registerPlugin(plugin);
    }
  }

  getPlugin(id: string): PreviewPlugin | undefined {
    return this.plugins.get(id);
  }

  getPlugins(): PreviewPlugin[] {
    return Array.from(this.plugins.values());
  }

  /**
   * Find a plugin that matches the given file path
   * @param filePath - The file path to match
   * @returns The matching plugin or undefined
   */
  findPluginForFile(filePath: string): PreviewPlugin | undefined {
    for (const plugin of this.plugins.values()) {
      for (const pattern of plugin.metadata.filePatterns) {
        if (minimatch(filePath, pattern)) {
          return plugin;
        }
      }
    }
    return undefined;
  }
}
