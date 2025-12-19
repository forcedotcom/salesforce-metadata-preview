// Implement PluginMetadata for Custom App
import { PluginMetadata, PreviewPlugin, Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';
import open from 'open';

export class CustomAppMetadata implements PreviewPlugin {
  private logger: Logger;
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

    const { instanceUrl, accessToken } = org;

    for (const query of queries) {
      try {
        const durableId = await this.executeQuery(instanceUrl, accessToken, query);
        if (durableId) {
          return durableId;
        }
      } catch (error) {
        this.logger.error('Query failed', { query, error });
      }
    }

    return undefined;
  }

  private async executeQuery(instanceUrl: string, accessToken: string, query: string): Promise<string | null> {
    const apiUrl = `${instanceUrl}/services/data/v64.0/query?q=${query.replace(/\s/g, '+')}`;
    const response = await fetch(apiUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    const data: any = await response.json();
    if (data?.done && data.records?.length > 0) {
      return data.records[0]?.DurableId || null;
    }

    return null;
  }
}
