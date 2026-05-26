import { PluginMetadata } from './pluginMetadata';
import { PluginOrgContext } from '../utils/orgUtils';

/**
 * Interface for metadata preview plugins
 */
export interface PreviewPlugin {
  readonly metadata: PluginMetadata;

  /**
   * Get the metadata UI URL for previewing in the browser
   * @param orgContext - Restricted org context for querying only
   * @param filePath - Path to the metadata file
   * @returns Relative URL for the metadata preview
   */
  getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string>;
}
