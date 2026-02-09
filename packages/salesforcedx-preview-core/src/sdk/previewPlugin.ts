import { PluginMetadata } from './pluginMetadata';
import { UIService } from '../ui/UIService';
import { OrgUtils } from '../utils/orgUtils';

/**
 * Interface for metadata preview plugins
 */
export interface PreviewPlugin {
  readonly metadata: PluginMetadata;

  /**
   * Initialize the plugin with UI service
   * @param uiService - The UI service for showing messages and progress
   */
  initialize(uiService: UIService): void;

  /**
   * Get the metadata UI URL for previewing in the browser
   * @param orgUtils - Org utilities for querying and operations
   * @param filePath - Path to the metadata file
   * @returns Relative URL for the metadata preview
   */
  getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string>;
}
