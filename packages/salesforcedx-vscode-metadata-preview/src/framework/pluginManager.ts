import { CustomAppMetadata } from '../metadata/customApp';
import { PreviewPlugin } from '../sdk/previewPlugin';
import { Logger } from '../logger/Logger';
import { minimatch } from 'minimatch';

export class PluginManager {
  private plugins: Map<string, PreviewPlugin> = new Map();
  private logger: Logger;

  constructor() {
    this.logger = new Logger('PluginManager');
  }

  loadPlugins() {
    const appMetadata = new CustomAppMetadata();

    this.plugins.set(appMetadata.metadata.id, appMetadata);
    this.logger.debug(`Loaded plugin: ${appMetadata.metadata.name}`);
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
