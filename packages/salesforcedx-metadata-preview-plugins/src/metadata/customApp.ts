/**
 * Plugin for previewing Salesforce Custom Applications
 */
import {
  PluginMetadata,
  PreviewPlugin,
  Logger,
  UIService,
  OrgUtils,
  Record
} from '@salesforce/salesforcedx-preview-core';

interface AppDefinitionRecord extends Record {
  DurableId: string;
}

export class CustomAppMetadata implements PreviewPlugin {
  private readonly logger: Logger;
  private uiService!: UIService;

  constructor() {
    this.logger = new Logger('CustomAppMetadata');
  }

  initialize(uiService: UIService): void {
    this.uiService = uiService;
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.customApplication',
    name: 'Custom Application',
    version: '1.0.0',
    description: 'Preview and manage Salesforce Custom Applications',
    author: 'Salesforce',
    filePatterns: ['**/*.app-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: true
  };

  async getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string> {
    // Extract app name from file path (e.g., MyApp.app-meta.xml -> MyApp)
    const appName = filePath?.split('/').pop()?.split('.')[0];
    if (!appName) {
      this.logger.error('Failed to extract app name from file path', { filePath });
      this.uiService.showError('Unable to determine app name from file path');
      throw new Error('Unable to determine app name from file path');
    }

    const durableId = await this.getAppDefinitionDurableId(orgUtils, appName);
    if (!durableId) {
      this.logger.error('App not found in org', { appName });
      this.uiService.showError(`App '${appName}' not found in org`);
      throw new Error(`App '${appName}' not found in org`);
    }

    const previewUrl = `/lightning/app/${durableId}`;
    this.logger.info('Generated preview URL', { appName, previewUrl });
    return previewUrl;
  }

  private async getAppDefinitionDurableId(orgUtils: OrgUtils, appName: string): Promise<string | undefined> {
    // Query by DeveloperName and Label separately (OR not supported in AppDefinition queries)
    const queries = [
      `SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE '${appName}'`,
      `SELECT DurableId FROM AppDefinition WHERE Label LIKE '${appName}'`
    ];

    for (const query of queries) {
      try {
        const result = await orgUtils.querySingleRecord<AppDefinitionRecord>(query, { tooling: false });
        if (result?.DurableId) {
          return result.DurableId;
        }
      } catch (error) {
        this.logger.debug('Query attempt failed', { query, error });
      }
    }

    return undefined;
  }
}
