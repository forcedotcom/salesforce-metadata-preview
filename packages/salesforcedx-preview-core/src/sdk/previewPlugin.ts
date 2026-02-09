import { PluginMetadata } from './pluginMetadata';
import { OrgUtils } from '../utils/orgUtils';

/**
 * Interface for metadata preview plugins
 */
export interface PreviewPlugin {
  readonly metadata: PluginMetadata;

  /**
   * Get the metadata UI URL for previewing in the browser
   * @param orgUtils - Org utilities for querying and operations
   * @param filePath - Path to the metadata file
   * @returns Relative URL for the metadata preview
   */
  getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string>;
}
