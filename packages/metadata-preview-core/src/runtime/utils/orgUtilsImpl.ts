import { Org, Connection, SfdcUrl } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { SObjectRecord, PluginOrgContext } from '../../sdk/orgContext';

/**
 * Org access for the engine and plugins, wrapping a `Connection`. Implements the
 * narrow read-only `PluginOrgContext` (`querySingleRecord`) handed to plugins,
 * plus the runtime-only `getFrontdoorUrl`.
 */
export class OrgUtilsImpl implements PluginOrgContext {
  private readonly connection: Connection;

  /** Per-preview `child(plugin.id)`-tagged logger handed to the plugin. */
  readonly logger: ILogger;

  constructor(connection: Connection, logger: ILogger) {
    this.connection = connection;
    this.logger = logger;
  }

  async querySingleRecord<T extends SObjectRecord>(
    query: string,
    options: { tooling?: boolean }
  ): Promise<T | undefined> {
    try {
      return await this.connection.singleRecordQuery<T>(query, {
        ...(options?.tooling ? { tooling: options.tooling } : {})
      });
    } catch (error) {
      // `singleRecordQuery` throws rather than resolving undefined. Only "no
      // rows" means the metadata isn't in the org → return undefined for a clean
      // "not found". Every other error (no-access, expired token, network,
      // ambiguous match) is real and must propagate. The discriminator is the
      // SfError name, which @salesforce/core doesn't export — hence the literal.
      if (error instanceof Error && error.name === 'SingleRecordQuery_NoRecords') {
        return undefined;
      }
      throw error;
    }
  }

  async getFrontdoorUrl(redirectUri?: string): Promise<string> {
    try {
      // getFrontDoorUrl is on Org, not Connection, so wrap the connection.
      const org = await Org.create({ connection: this.connection });

      // W-23272084: `Org.getFrontDoorUrl(redirectUri)` posts to
      // `/services/oauth2/singleaccess?redirect_uri=<redirectUri>`, and that OAuth2
      // UI-Bridge endpoint REJECTS an absolute cross-host redirect_uri with
      // `Invalid_Param` (it only accepts a same-org relative path). But a UIBundle
      // app's launch URL (AppMenuItem.StartUrl) IS absolute and cross-host — the
      // `--c…my.salesforce-app` app host on a *.wb.crm.dev preview org. So for an
      // absolute target we mint a real OTP frontdoor via singleaccess WITHOUT a
      // redirect (a valid, same-host request), then rewrite its `startURL` to the
      // absolute target. Classic `frontdoor.jsp` carries an absolute cross-host
      // `startURL` through its VF session-bridge and lands on it authenticated
      // (keep otp/cshc verbatim, swap only startURL). `checkLightningDomain()` is
      // intentionally skipped for this branch — the target is the `--c` app host
      // (which that check would reject), while the frontdoor URL itself is on the
      // trusted instance host.
      const isAbsolute = /^https?:\/\//i.test(redirectUri ?? '');
      if (isAbsolute) {
        const baseFrontdoor = await org.getFrontDoorUrl();
        const url = new SfdcUrl(baseFrontdoor);
        url.searchParams.set('startURL', redirectUri!);
        return url.toString();
      }

      const frontDoorUrl = await org.getFrontDoorUrl(redirectUri);
      await new SfdcUrl(frontDoorUrl).checkLightningDomain();
      return frontDoorUrl;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to get frontdoor URL: ${message}`);
    }
  }
}
