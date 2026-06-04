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
    // Escape single quotes to prevent SOQL injection.
    const escapedAppName = appName.replace(/'/g, "\\'");

    // The file basename is the app's DeveloperName, so match it EXACTLY (`=`),
    // not `LIKE`: under LIKE, an app name's underscores act as single-char
    // wildcards (e.g. `Sales_Console` would also match `SalesXConsole`), which
    // can over-match — silently resolving the wrong app, or matching multiple
    // and rejecting. `=` on the unique DeveloperName is exact and unambiguous.
    // The Label fallback (also exact) covers the rare case where the file name
    // is the label rather than the developer name. (OR isn't supported on
    // AppDefinition, hence two sequential queries.)
    const queries = [
      `SELECT DurableId FROM AppDefinition WHERE DeveloperName = '${escapedAppName}'`,
      `SELECT DurableId FROM AppDefinition WHERE Label = '${escapedAppName}'`
    ];

    for (const query of queries) {
      // `querySingleRecord` returns undefined for a genuine no-rows match (try
      // the next query) and REJECTS on real failures (auth/permission/network/
      // ambiguous match) — let those propagate so we don't misreport "not found".
      const result = await orgContext.querySingleRecord<AppDefinitionRecord>(query, { tooling: false });
      if (result?.DurableId) {
        return result.DurableId;
      }
    }

    return undefined;
  }
}
