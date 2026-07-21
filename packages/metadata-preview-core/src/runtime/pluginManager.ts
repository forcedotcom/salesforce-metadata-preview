import { PreviewPlugin } from '../sdk/previewPlugin';
import { IUIService } from '../sdk/uiService';
import { ILogger } from '../sdk/logger';
import { getAllPlugins } from '../plugins';
import { matchPattern } from './pathMatcher';

/**
 * Plugin registry + file-pattern matcher.
 *
 * Composed by the `PreviewEngine` facade. Runtime-internal — not exported from
 * the package's public surface; hosts reach plugin discovery via
 * `engine.findPlugin(filePath)` instead.
 */
export class PluginManager {
  private readonly plugins: Map<string, PreviewPlugin> = new Map();
  private readonly logger: ILogger;
  private readonly uiService: IUIService;

  constructor(uiService: IUIService, logger: ILogger) {
    this.logger = logger.child('PluginManager');
    this.uiService = uiService;
    // Automatically load all plugins
    this.loadPlugins();
  }

  private loadPlugins(): void {
    this.logger.info('Loading plugins...');
    const plugins = getAllPlugins();
    for (const plugin of plugins) {
      this.plugins.set(plugin.metadata.id, plugin);
      this.logger.debug(`Registered plugin: ${plugin.metadata.name}`, { id: plugin.metadata.id });
    }
    this.logger.info(`Loaded ${plugins.length} plugin(s)`);
  }

  /**
   * Find a plugin that matches the given file path
   * @param filePath - The file path to match
   * @returns The matching plugin or undefined
   */
  findPluginForFile(filePath: string): PreviewPlugin | undefined {
    for (const plugin of this.plugins.values()) {
      for (const pattern of plugin.metadata.filePatterns) {
        if (matchPattern(filePath, pattern)) {
          return plugin;
        }
      }
    }
    return undefined;
  }

  /**
   * Look up a registered plugin by its metadata id.
   *
   * Used by the engine to select a plugin explicitly rather than by file-pattern
   * matching — notably the home plugin (`salesforce.home`), whose empty
   * `filePatterns` means it is never reachable via `findPluginForFile`.
   * @param id - The plugin's `metadata.id`
   * @returns The matching plugin or undefined
   */
  getPluginById(id: string): PreviewPlugin | undefined {
    return this.plugins.get(id);
  }
}
