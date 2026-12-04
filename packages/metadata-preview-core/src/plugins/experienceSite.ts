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
    assignPermsets: false,
    // The site domain is a separate auth realm from the org's admin session, so a
    // frontdoor cannot sign into it and would land on a login page instead.
    useFrontdoor: false
  };

  async getMetadataUIURL(
    orgContext: PluginOrgContext,
    filePath: string,
    projectFiles?: PluginProjectFiles
  ): Promise<string> {
    const { name: siteName, derivedFromNetworkFileName } = await this.resolveSiteDeveloperName(
      orgContext,
      filePath,
      projectFiles
    );

    // Correlate on the site DeveloperName (the stable key the template ships),
    // NOT `urlPathPrefix`: templates can carry conflicting prefixes and the org
    // may rename the deployed path, so the org-resolved URL is authoritative.
    // A network with a `picassoSite` is served by that separate (digital experience)
    // site; the CustomSite's own URL is a legacy login-gated entry point.
    const picassoSiteName = await this.resolvePicassoSiteName(orgContext, filePath, siteName, projectFiles);
    let site: SiteRecord | undefined;
    if (picassoSiteName && picassoSiteName !== siteName) {
      site = await orgContext.querySingleRecord<SiteRecord>(
        `SELECT Id FROM Site WHERE Name = '${escapeSoql(picassoSiteName)}'`,
        { tooling: false }
      );
    }
    if (!site?.Id) {
      site = await orgContext.querySingleRecord<SiteRecord>(
        `SELECT Id FROM Site WHERE Name = '${escapeSoql(siteName)}'`,
        { tooling: false }
      );
    }
    if (!site?.Id) {
      orgContext.logger.error('Site not found in org', { siteName });
      // A network file name is only a best guess for the site DeveloperName
      // (network names can be label-like or URL-encoded and differ from the site).
      throw new Error(
        `Site '${siteName}' not found in org` +
          (derivedFromNetworkFileName
            ? ` (name was derived from the network file name; the network's <site> element could not be read)`
            : '')
      );
    }

    const detail = await orgContext.querySingleRecord<SiteDetailRecord>(
      `SELECT SecureUrl FROM SiteDetail WHERE DurableId = '${escapeSoql(site.Id)}'`,
      { tooling: false }
    );
    const siteUrl = detail?.SecureUrl;
    if (!siteUrl) {
      orgContext.logger.error('Site has no resolvable URL', { siteName });
      throw new Error(`Site '${siteName}' has no resolvable URL in org`);
    }

    orgContext.logger.info('Generated Experience Site preview URL', { siteName, siteUrl });
    return siteUrl;
  }

  /**
   * Reads `<picassoSite>` from the network file (the file itself, or the sibling
   * `networks/<site>.network-meta.xml` for a site file). Undefined when absent or unreadable.
   */
  private async resolvePicassoSiteName(
    orgContext: PluginOrgContext,
    filePath: string,
    siteName: string,
    projectFiles?: PluginProjectFiles
  ): Promise<string | undefined> {
    if (!projectFiles?.readFile) {
      return undefined;
    }
    const networkPath = filePath.endsWith(NETWORK_SUFFIX)
      ? filePath
      : path.resolve(path.dirname(filePath), '..', 'networks', `${siteName}${NETWORK_SUFFIX}`);
    try {
      const xml = await projectFiles.readFile(networkPath);
      return /<picassoSite>([^<]+)<\/picassoSite>/.exec(xml)?.[1]?.trim() || undefined;
    } catch (err) {
      orgContext.logger.debug('Could not read network file for picassoSite', {
        networkPath,
        error: err instanceof Error ? err.message : String(err)
      });
      return undefined;
    }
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
  ): Promise<{ name: string; derivedFromNetworkFileName: boolean }> {
    const isNetwork = filePath.endsWith(NETWORK_SUFFIX);
    if (isNetwork && projectFiles?.readFile) {
      try {
        const xml = await projectFiles.readFile(filePath);
        // Known limits: a plain regex, so it would also match inside an XML
        // comment and does not decode entities (e.g. `&amp;`). Fine for standard
        // template output; a miss falls through to the file-name guess below.
        const match = /<site>([^<]+)<\/site>/.exec(xml);
        if (match?.[1]?.trim()) {
          return { name: match[1].trim(), derivedFromNetworkFileName: false };
        }
      } catch (err) {
        orgContext.logger.warn('Could not read network-meta.xml — using file name as site name', {
          filePath,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    return {
      name: path.basename(filePath, isNetwork ? NETWORK_SUFFIX : SITE_SUFFIX),
      derivedFromNetworkFileName: isNetwork
    };
  }
}
