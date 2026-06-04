import { Org, Connection, SfdcUrl } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { SObjectRecord, PluginOrgContext } from '../../sdk/orgContext';

/**
 * Runtime-internal org utilities consumed by `PreviewEngine`.
 *
 * Implements the narrow `PluginOrgContext` (a single `querySingleRecord`)
 * exposed to plugin authors, plus the runtime-only `getFrontdoorUrl` used by
 * the engine to wrap the source connection in an `Org` and mint a frontdoor
 * URL. The class wraps a `Connection` rather than an `Org` — the single
 * `Org.create({ connection })` call inside `getFrontdoorUrl` is the only such
 * call in the runtime (any additional match means the abstraction has leaked,
 * see the boundary grep enforced by the phase reviewer).
 */
export class OrgUtilsImpl implements PluginOrgContext {
  private readonly connection: Connection;

  /**
   * Engine-scoped logger exposed to the plugin through `PluginOrgContext`.
   * The engine supplies a `child(plugin.metadata.id)`-tagged logger per
   * preview, so it's safe in multi-tenant hosts.
   */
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
      // `singleRecordQuery` throws (it never resolves `undefined`): NoRecords for
      // zero rows, MultipleRecords for >1, plus the usual auth/permission/network
      // SfErrors. ONLY "no rows" means "this metadata isn't in the org" — return
      // undefined for that so callers can render a clean "not found". Every other
      // error (a present-but-unqueryable component, an expired token, a network
      // blip, an ambiguous match) is a REAL failure and must propagate, not be
      // misreported as "not found". The discriminator is the SfError name
      // (`SingleRecordQueryErrors.NoRecords`), which is not exported from
      // `@salesforce/core`, hence the string literal.
      if (error instanceof Error && error.name === 'SingleRecordQuery_NoRecords') {
        return undefined;
      }
      throw error;
    }
  }

  async getFrontdoorUrl(redirectUri?: string): Promise<string> {
    try {
      // The single allowed `Org.create({ connection })` call in the runtime —
      // wraps the connection so we can call `getFrontDoorUrl`, which is only
      // exposed by `Org` (not `Connection`).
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
