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

  /**
   * Whether the URL from `getMetadataUIURL` is opened through a frontdoor login
   * (default: true). Set false when the target lives in a separate auth realm
   * (e.g. an Experience Cloud site domain) where the preview org's admin session
   * cannot be bridged; the URL is then opened as-is.
   */
  useFrontdoor?: boolean;
}
