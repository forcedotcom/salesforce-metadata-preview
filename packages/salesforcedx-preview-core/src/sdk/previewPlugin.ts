import { OrgInfo } from '../types/orgInfo';
import { PluginMetadata } from './pluginMetadata';
import { UIService } from '../ui/UIService';

export interface PreviewPlugin {
  readonly metadata: PluginMetadata;

  /**
   * Initialize the plugin with UI service
   * @param uiService - The UI service for showing messages and progress
   */
  initialize(uiService: UIService): void;

  openPreview(org: OrgInfo, filePath: string): Promise<void>;
}
