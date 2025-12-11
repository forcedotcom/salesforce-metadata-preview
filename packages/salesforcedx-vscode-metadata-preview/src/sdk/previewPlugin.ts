import { OrgInfo } from '@salesforce/salesforcedx-utils';
import { PluginMetadata } from './pluginMetadata';

export interface PreviewPlugin {
  readonly metadata: PluginMetadata;

  openPreview(org: OrgInfo, filePath: string): Promise<void>;
}
