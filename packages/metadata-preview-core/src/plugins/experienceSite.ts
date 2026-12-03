/**
 * Plugin for previewing Experience Cloud sites (CustomSite / Network).
 *
 * Without this plugin an Experience-Site-only project (e.g. the b2x "External
 * User App" template: CustomSite + Network + DigitalExperienceBundle, no
 * CustomApplication) has nothing to select but Apex classes / permission sets,
 * so the engine falls back to a Setup page instead of the site.
 */
import * as path from 'path';
import { PluginMetadata, PreviewPlugin, PluginOrgContext, PluginProjectFiles, SObjectRecord, escapeSoql } from '../sdk';

interface SiteRecord extends SObjectRecord {
  Id: string;
}

interface SiteDetailRecord extends SObjectRecord {
  SecureUrl?: string;
  Url?: string;
}

const SITE_SUFFIX = '.site-meta.xml';
const NETWORK_SUFFIX = '.network-meta.xml';

export class ExperienceSiteMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.experiencesite',
    name: 'Experience Site',
    version: '1.0.0',
    description: 'Preview Experience Cloud sites at their live site URL',
    author: 'Salesforce',
    filePatterns: ['**/*.site-meta.xml', '**/*.network-meta.xml'],
    assignPermsets: false
  };

  async getMetadataUIURL(
    orgContext: PluginOrgContext,
    filePath: string,
    projectFiles?: PluginProjectFiles
  ): Promise<string> {
    const siteName = await this.resolveSiteDeveloperName(orgContext, filePath, projectFiles);
    if (!siteName) {
      orgContext.logger.error('Failed to extract site name from file path', { filePath });
      throw new Error('Unable to determine site name from file path');
    }

    // Correlate on the site DeveloperName (the stable key the template ships),
    // NOT `urlPathPrefix`: templates can carry conflicting prefixes and the org
    // may rename the deployed path, so the org-resolved URL is authoritative.
    const site = await orgContext.querySingleRecord<SiteRecord>(
      `SELECT Id FROM Site WHERE Name = '${escapeSoql(siteName)}'`,
      { tooling: false }
    );
    if (!site?.Id) {
      orgContext.logger.error('Site not found in org', { siteName });
      throw new Error(`Site '${siteName}' not found in org`);
    }

    const detail = await orgContext.querySingleRecord<SiteDetailRecord>(
      `SELECT SecureUrl, Url FROM SiteDetail WHERE DurableId = '${escapeSoql(site.Id)}'`,
      { tooling: false }
    );
    const siteUrl = detail?.SecureUrl || detail?.Url;
    if (!siteUrl) {
      orgContext.logger.error('Site has no resolvable URL', { siteName });
      throw new Error(`Site '${siteName}' has no resolvable URL in org`);
    }

    orgContext.logger.info('Generated Experience Site preview URL', { siteName, siteUrl });
    return siteUrl;
  }

  /**
   * `*.site-meta.xml` is named by the site DeveloperName. A `*.network-meta.xml`
   * is named by the Network, which may differ from its site, so prefer the
   * `<site>` element when the host can read the file; otherwise use the
   * file name (identical to the site name in the standard templates).
   */
  private async resolveSiteDeveloperName(
    orgContext: PluginOrgContext,
    filePath: string,
    projectFiles?: PluginProjectFiles
  ): Promise<string> {
    if (filePath.endsWith(NETWORK_SUFFIX) && projectFiles?.readFile) {
      try {
        const xml = await projectFiles.readFile(filePath);
        const match = /<site>([^<]+)<\/site>/.exec(xml);
        if (match?.[1]?.trim()) {
          return match[1].trim();
        }
      } catch (err) {
        orgContext.logger.warn('Could not read network-meta.xml — using file name as site name', {
          filePath,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    return path.basename(filePath, filePath.endsWith(NETWORK_SUFFIX) ? NETWORK_SUFFIX : SITE_SUFFIX);
  }
}
