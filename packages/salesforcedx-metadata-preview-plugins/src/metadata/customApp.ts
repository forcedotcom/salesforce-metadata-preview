/**
 * Plugin for previewing Salesforce Custom Applications
 */
import { PluginMetadata, PreviewPlugin, Logger, PluginOrgContext, Record } from '@salesforce/salesforcedx-preview-core';

interface AppDefinitionRecord extends Record {
  DurableId: string;
}

export class CustomAppMetadata implements PreviewPlugin {
  private readonly logger: Logger;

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
    supportsPreviewInIDE: false,
    assignPermsets: true
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    // Extract app name from file path (e.g., MyApp.app-meta.xml -> MyApp)
    const appName = filePath?.split('/').pop()?.split('.')[0];
    if (!appName) {
      this.logger.error('Failed to extract app name from file path', { filePath });
      throw new Error('Unable to determine app name from file path');
    }

    const durableId = await this.getAppDefinitionDurableId(orgContext, appName);
    if (!durableId) {
      this.logger.error('App not found in org', { appName });
      throw new Error(`App '${appName}' not found in org`);
    }

    const previewUrl = `/lightning/app/${durableId}`;
    this.logger.info('Generated preview URL', { appName, previewUrl });
    return previewUrl;
  }

  private async getAppDefinitionDurableId(orgContext: PluginOrgContext, appName: string): Promise<string | undefined> {
    // Escape single quotes to prevent SQL injection
    const escapedAppName = appName.replace(/'/g, "\\'");

    // Query by DeveloperName and Label separately (OR not supported in AppDefinition queries)
    const queries = [
      `SELECT DurableId FROM AppDefinition WHERE DeveloperName LIKE '${escapedAppName}'`,
      `SELECT DurableId FROM AppDefinition WHERE Label LIKE '${escapedAppName}'`
    ];

    for (const query of queries) {
      try {
        const result = await orgContext.querySingleRecord<AppDefinitionRecord>(query, { tooling: false });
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
