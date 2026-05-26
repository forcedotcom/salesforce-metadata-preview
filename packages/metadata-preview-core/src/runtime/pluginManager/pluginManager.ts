import { PreviewPlugin, ILogger } from '../../sdk';
import { getAllPlugins } from '../../plugins';
import { matchPattern } from './pathMatcher';

/**
 * Plugin manager for the metadata preview framework.
 *
 * Responsibilities:
 * - Load and register preview plugins
 * - Validate plugin metadata
 * - Match files to plugins based on patterns and priority
 * - Initialize plugins with platform context
 */
export class PluginManager {
  private readonly plugins: Map<string, PreviewPlugin> = new Map();
  private readonly logger: ILogger;

  constructor(logger: ILogger) {
    this.logger = logger;
  }

  /**
   * Load all built-in plugins.
   * This should be called during framework initialization.
   */
  loadPlugins(): void {
    this.logger.info('Loading plugins...');
    const plugins = getAllPlugins(this.logger);

    for (const plugin of plugins) {
      this.validateAndRegister(plugin);
    }

    this.logger.info(`Loaded ${plugins.length} plugin(s)`);
  }

  /**
   * Validate and register a plugin.
   * @param plugin Plugin to register
   * @throws If plugin metadata is invalid
   */
  private validateAndRegister(plugin: PreviewPlugin): void {
    const { id, name, filePatterns } = plugin.metadata;

    // Validate required fields
    if (!id || id.trim().length === 0) {
      throw new Error(`Plugin validation failed: id is required`);
    }

    if (!name || name.trim().length === 0) {
      throw new Error(`Plugin validation failed: name is required for plugin ${id}`);
    }

    if (!filePatterns || filePatterns.length === 0) {
      throw new Error(`Plugin validation failed: filePatterns is required for plugin ${id}`);
    }

    // Check for duplicate IDs
    if (this.plugins.has(id)) {
      throw new Error(`Plugin validation failed: duplicate plugin ID ${id}`);
    }

    // Register the plugin
    this.plugins.set(id, plugin);
    this.logger.debug(`Registered plugin: ${name}`, { id });
  }

  /**
   * Register a single plugin (for third-party extensions).
   * @param plugin Plugin to register
   */
  registerPlugin(plugin: PreviewPlugin): void {
    this.validateAndRegister(plugin);
  }

  /**
   * Register multiple plugins.
   * @param plugins Plugins to register
   */
  registerPlugins(plugins: PreviewPlugin[]): void {
    for (const plugin of plugins) {
      this.validateAndRegister(plugin);
    }
  }

  /**
   * Get a plugin by ID.
   * @param id Plugin ID
   * @returns Plugin instance, or undefined if not found
   */
  getPlugin(id: string): PreviewPlugin | undefined {
    return this.plugins.get(id);
  }

  /**
   * Get all registered plugins.
   * @returns Array of all plugins
   */
  getPlugins(): PreviewPlugin[] {
    return Array.from(this.plugins.values());
  }

  /**
   * Find the best plugin that matches the given file path.
   *
   * Selection algorithm:
   * 1. Filter to plugins whose filePatterns match the path
   * 2. If multiple match, sort by priority (higher wins)
   * 3. Return the first (highest priority) match
   *
   * @param filePath File path to match (absolute or relative)
   * @returns Matching plugin, or undefined if no match
   */
  findPluginForFile(filePath: string): PreviewPlugin | undefined {
    const candidates: Array<{ plugin: PreviewPlugin; priority: number }> = [];

    // Find all matching plugins
    for (const plugin of this.plugins.values()) {
      for (const pattern of plugin.metadata.filePatterns) {
        if (matchPattern(filePath, pattern)) {
          const priority = plugin.metadata.priority ?? 0;
          candidates.push({ plugin, priority });
          break; // Only need one pattern match per plugin
        }
      }
    }

    // No matches
    if (candidates.length === 0) {
      return undefined;
    }

    // Single match
    if (candidates.length === 1) {
      return candidates[0].plugin;
    }

    // Multiple matches - sort by priority (descending)
    candidates.sort((a, b) => b.priority - a.priority);

    const winner = candidates[0];
    this.logger.debug(
      `Multiple plugins matched file ${filePath}, selected ${winner.plugin.metadata.id} (priority: ${winner.priority})`
    );

    return winner.plugin;
  }

  /**
   * Unregister a plugin by ID.
   * @param id Plugin ID
   * @returns True if plugin was found and removed
   */
  unregisterPlugin(id: string): boolean {
    const existed = this.plugins.delete(id);
    if (existed) {
      this.logger.debug(`Unregistered plugin: ${id}`);
    }
    return existed;
  }

  /**
   * Clear all registered plugins.
   */
  clear(): void {
    this.plugins.clear();
    this.logger.debug('Cleared all plugins');
  }
}
