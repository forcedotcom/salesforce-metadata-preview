/**
 * Plugin metadata information
 *
 * Contains identifying and descriptive information about a plugin.
 */
export interface PluginMetadata {
  /** Unique identifier (e.g., 'salesforce.object') */
  id: string;

  /** Display name */
  name: string;

  /** Version (semver) */
  version: string;

  /** Description */
  description?: string;

  /** Team/author */
  author: string;

  /** File patterns this plugin handles */
  filePatterns: string[];

  /** Indicates if permission sets should be assigned before preview (default: false) */
  assignPermsets?: boolean;

  /** Priority for conflict resolution when multiple plugins match (higher wins) */
  priority?: number;
}
