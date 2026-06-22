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
      const frontDoorUrl = await org.getFrontDoorUrl(redirectUri);
      await new SfdcUrl(frontDoorUrl).checkLightningDomain();
      return frontDoorUrl;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to get frontdoor URL: ${message}`);
    }
  }
}
