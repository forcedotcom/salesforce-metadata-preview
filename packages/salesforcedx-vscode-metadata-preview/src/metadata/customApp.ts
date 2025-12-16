// Implement PluginMetadata for Custom App
import { OrgInfo } from '@salesforce/salesforcedx-utils-preview-org';
import { PluginMetadata } from '../sdk/pluginMetadata';
import { PreviewPlugin } from '../sdk/previewPlugin';
import { Logger } from '../logger/Logger';


export class CustomAppMetadata implements PreviewPlugin {
  private logger: Logger;

  constructor() {
    this.logger = new Logger('CustomAppMetadata');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.customApplication',
    name: 'Custom Application',
    version: '1.0.0',
    description: 'Preview and manage Salesforce Custom Applications',
    author: 'Salesforce',
    filePatterns: ['**/*.app-meta.xml'],
    supportsPreviewInIDE: false
  };

  async openPreview(org: OrgInfo, filePath: string): Promise<void> {
    this.logger.info('Opening custom app preview', { filePath });

    // Extract app name from filePath. app name ends with .app-meta.xml
    
  }

  async getAppDefinitionDurableId(connection: Connection, appName: string): Promise<string | undefined> {
    // NOTE: We have to break up the query and run against different columns separately instead
    // of using OR statement, otherwise we'll get the error 'Disjunctions not supported'
    const devNameQuery = `SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE '${appName}'`;
    const labelQuery = `SELECT DurableId FROM AppDefinition WHERE Label LIKE '${appName}'`;

    // First attempt to resolve using DeveloperName
    let result = await connection.query<{ DurableId: string }>(devNameQuery);
    if (result.totalSize > 0) {
      return result.records[0].DurableId;
    }

    // If no matches, then resolve using Label
    result = await connection.query<{ DurableId: string }>(labelQuery);
    if (result.totalSize > 0) {
      return result.records[0].DurableId;
    }

    return undefined;
  }
}
