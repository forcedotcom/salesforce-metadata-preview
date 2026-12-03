/**
 * Plugin for previewing Salesforce Custom Applications
 */
import * as path from 'path';
import { PluginMetadata, PreviewPlugin, PluginOrgContext, PluginProjectFiles, SObjectRecord, escapeSoql } from '../sdk';

interface AppDefinitionRecord extends SObjectRecord {
  DurableId: string;
}

interface AppMenuItemRecord extends SObjectRecord {
  StartUrl?: string;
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

  async getMetadataUIURL(
    orgContext: PluginOrgContext,
    filePath: string,
    projectFiles?: PluginProjectFiles
  ): Promise<string> {
    const appName = path.basename(filePath, '.app-meta.xml');
    if (!appName) {
      orgContext.logger.error('Failed to extract app name from file path', { filePath });
      throw new Error('Unable to determine app name from file path');
    }

    // W-23272084: a UIBundle-backed CustomApplication (an LWR/React app) launches
    // via `AppMenuItem.StartUrl` — the fully-resolved cross-host `/app/c__<name>`
    // salesforce.app URL core computes. The generic `/lightning/app/<DurableId>`
    // path below lands a UIBundle app at Lightning HOME, and on `*.wb.crm.dev`
    // preview-org hosts it 404s on the plain `my.salesforce.com` host entirely.
    // For a plain (tab-based) Lightning app we must NOT read StartUrl: core
    // returns a Classic `/home/home.jsp?tsid=…` URL there. Every failure mode
    // falls through to the DurableId path — a working (if suboptimal) preview
    // beats a thrown error.
    if (await this.isUiBundleApp(orgContext, filePath, projectFiles)) {
      try {
        const startUrl = await this.resolveUiBundleStartUrl(orgContext, appName);
        if (startUrl) {
          orgContext.logger.info('Generated UIBundle preview URL from AppMenuItem.StartUrl', { appName, startUrl });
          return startUrl;
        }
      } catch (err) {
        orgContext.logger.warn(err instanceof Error ? err.message : String(err), { appName });
        throw new Error(
          `App '${appName}' not found in org. The app may not be deployed or your project does not have the necessary permission sets to view the app.`
        );
      }
      orgContext.logger.warn(
        'UIBundle app but no AppMenuItem.StartUrl resolved — falling back to /lightning/app/<DurableId>',
        { appName }
      );
    }

    const durableId = await this.getAppDefinitionDurableId(orgContext, appName);
    if (!durableId) {
      orgContext.logger.error('App not found in org', { appName });
      throw new Error(
        `App '${appName}' not found in org. The app may not be deployed or your project does not have the necessary permission sets to view the app.`
      );
    }

    const previewUrl = `/lightning/app/${durableId}`;
    orgContext.logger.info('Generated preview URL', { appName, previewUrl });
    return previewUrl;
  }

  /**
   * True if the CustomApplication at `filePath` is UIBundle-backed — detected by
   * a `<uiBundle>` element in the app-meta.xml source (the source of truth for
   * what was deployed), so it works before the AppMenuItem row is visible and
   * needs no extra SOQL. The file is read through the host's `readFile`
   * capability (never `fs` directly), keeping the plugin host-agnostic.
   *
   * Degrades to `false` ("not a UIBundle app") when the host provides no
   * `readFile` or the read rejects — a working generic launcher beats a thrown
   * error. (For a UIBundle app this fallback is suboptimal, but the host that
   * omits `readFile` has opted out of the source-of-truth check.)
   */
  private async isUiBundleApp(
    orgContext: PluginOrgContext,
    filePath: string,
    projectFiles?: PluginProjectFiles
  ): Promise<boolean> {
    if (!projectFiles?.readFile) {
      orgContext.logger.debug(
        'Host provides no readFile — cannot detect UIBundle from source, treating as non-UIBundle',
        {
          filePath
        }
      );
      return false;
    }
    try {
      const xml = await projectFiles.readFile(filePath);
      return /<uiBundle>[^<]+<\/uiBundle>/.test(xml);
    } catch (err) {
      orgContext.logger.warn('Could not read app-meta.xml to detect UIBundle — treating as non-UIBundle', {
        filePath,
        error: err instanceof Error ? err.message : String(err)
      });
      return false;
    }
  }

  /**
   * Resolve a UIBundle app's launch URL via `SELECT StartUrl FROM AppMenuItem`.
   * Core computes the fully-resolved cross-host `/app/c__<name>` URL; return it
   * verbatim (constructing it host-side is brittle and breaks on non
   * salesforce.com hosts like `*.wb.crm.dev`). Returns undefined on no row / no
   * StartUrl / AppMenuItem query error so the caller can fall back. Throws if the
   * app has no AppDefinition (not deployed / no access) — that is not a fallback case.
   */
  private async resolveUiBundleStartUrl(orgContext: PluginOrgContext, appName: string): Promise<string | undefined> {
    const escapedAppName = escapeSoql(appName);
    const accessResult = await orgContext.querySingleRecord<AppDefinitionRecord>(
      `SELECT DurableId FROM AppDefinition WHERE DeveloperName = '${escapedAppName}'`,
      { tooling: false }
    );
    if (!accessResult?.DurableId) {
      throw new Error(`AppDefinition not found for app '${appName}'`);
    }
    try {
      const result = await orgContext.querySingleRecord<AppMenuItemRecord>(
        `SELECT StartUrl FROM AppMenuItem WHERE Name = '${escapedAppName}' LIMIT 1`,
        { tooling: false }
      );
      return result?.StartUrl || undefined;
    } catch (err) {
      orgContext.logger.warn('AppMenuItem.StartUrl query failed — falling back', {
        appName,
        error: err instanceof Error ? err.message : String(err)
      });
      return undefined;
    }
  }

  private async getAppDefinitionDurableId(orgContext: PluginOrgContext, appName: string): Promise<string | undefined> {
    const escapedAppName = escapeSoql(appName);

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
