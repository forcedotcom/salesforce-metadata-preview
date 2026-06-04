/**
 * Plugin for previewing Salesforce Custom Applications
 */
import { PluginMetadata, PreviewPlugin, PluginOrgContext, SObjectRecord } from '../sdk';

interface AppDefinitionRecord extends SObjectRecord {
  DurableId: string;
}

export class CustomAppMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.customApplication',
    name: 'Custom Application',
    version: '1.0.0',
    description: 'Preview and manage Salesforce Custom Applications',
    author: 'Salesforce',
    filePatterns: ['**/*.app-meta.xml'],
    assignPermsets: true
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    // Extract app name from file path (e.g., MyApp.app-meta.xml -> MyApp)
    const appName = filePath?.split('/').pop()?.split('.')[0];
    if (!appName) {
      orgContext.logger.error('Failed to extract app name from file path', { filePath });
      throw new Error('Unable to determine app name from file path');
    }

    const durableId = await this.getAppDefinitionDurableId(orgContext, appName);
    if (!durableId) {
      orgContext.logger.error('App not found in org', { appName });
      throw new Error(`App '${appName}' not found in org`);
    }

    const previewUrl = `/lightning/app/${durableId}`;
    orgContext.logger.info('Generated preview URL', { appName, previewUrl });
    return previewUrl;
  }

  private async getAppDefinitionDurableId(orgContext: PluginOrgContext, appName: string): Promise<string | undefined> {
    const escapedAppName = appName.replace(/'/g, "\\'");

    // Match DeveloperName with `=`, not `LIKE`: under LIKE an app name's
    // underscores act as wildcards and can resolve the wrong app. The Label
    // fallback covers files named by label rather than developer name (OR isn't
    // supported on AppDefinition, so two sequential queries).
    const queries = [
      `SELECT DurableId FROM AppDefinition WHERE DeveloperName = '${escapedAppName}'`,
      `SELECT DurableId FROM AppDefinition WHERE Label = '${escapedAppName}'`
    ];

    for (const query of queries) {
      // undefined => no rows (try the next query); real failures propagate.
      const result = await orgContext.querySingleRecord<AppDefinitionRecord>(query, { tooling: false });
      if (result?.DurableId) {
        return result.DurableId;
      }
    }

    return undefined;
  }
}
