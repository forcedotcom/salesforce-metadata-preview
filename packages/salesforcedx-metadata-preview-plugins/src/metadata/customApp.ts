// Implement PluginMetadata for Custom App
import {
  PluginMetadata,
  PreviewPlugin,
  Logger,
  OrgInfo,
  UIService,
  SalesforceQueryService
} from '@salesforce/salesforcedx-preview-core';
import open from 'open';

interface AppDefinitionRecord {
  DurableId: string;
}

export class CustomAppMetadata implements PreviewPlugin {
  private readonly logger: Logger;
  private readonly queryService: SalesforceQueryService;
  private uiService!: UIService;

  constructor() {
    this.logger = new Logger('CustomAppMetadata');
    this.queryService = new SalesforceQueryService();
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

  async openPreview(org: OrgInfo, filePath: string): Promise<void> {
    this.logger.info('Opening custom app preview', { filePath });

    // Extract app name from filePath. app name ends with .app-meta.xml
    const appName = filePath?.split('/').pop()?.split('.')[0];
    if (!appName) {
      this.logger.error('No app name found in file path', { filePath });
      this.uiService.showError('No app name found');
      return;
    }
    const durableId = await this.getAppDefinitionDurableId(org, appName);

    if (!durableId) {
      this.logger.error('No DurableId found for app', { appName });
      this.uiService.showError(`Could not find app: ${appName}`);
      return;
    }

    const previewUrl = `${org.instanceUrl}/lightning/app/${durableId}`;
    this.logger.info('Opening app preview URL', { previewUrl });
    await open(previewUrl);
  }

  async getAppDefinitionDurableId(org: OrgInfo, appName: string): Promise<string | undefined> {
    // NOTE: We have to break up the query and run against different columns separately instead
    // of using OR statement, otherwise we'll get the error 'Disjunctions not supported'
    const queries = [
      `SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE '${appName}'`,
      `SELECT DurableId FROM AppDefinition WHERE Label LIKE '${appName}'`
    ];

    const { instanceUrl, accessToken, apiVersion } = org;

    for (const query of queries) {
      try {
        const result = await this.queryService.executeQuery<AppDefinitionRecord>(
          instanceUrl,
          accessToken,
          apiVersion,
          query
        );
        if (result && result.records.length > 0) {
          return result.records[0].DurableId;
        }
      } catch (error) {
        this.logger.error('Query failed', { query, error });
      }
    }

    return undefined;
  }
}
