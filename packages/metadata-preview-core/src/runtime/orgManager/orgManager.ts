import { AuthInfo, Connection } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../sdk/previewStorage';
import { createOrg } from './createOrg';

/**
 * Handle returned from `getOrCreatePreviewOrg`: a usable Connection paired
 * with the persisted PreviewOrgRecord (so callers can read pipeline state
 * like `isDeploymentDone` without re-fetching from storage).
 */
export interface PreviewOrgHandle {
  connection: Connection;
  record: PreviewOrgRecord;
}

/**
 * Manages a single preview org instance throughout its lifecycle.
 *
 * Phase 4c: the manager no longer reaches into `~/.sfdx`. It consumes the
 * host-supplied `IPreviewStorage` for record persistence and a
 * `getSourceConnection` callback for source-org access. The only direct
 * `@salesforce/core` use here is `AuthInfo.create({ accessTokenOptions })` to
 * rebuild a `Connection` from the persisted record (which is universal —
 * doesn't touch any auth file system).
 */
export class OrgManager {
  public readonly storage: IPreviewStorage;
  private readonly getSourceConnection: () => Promise<Connection>;
  private readonly uiService: IUIService;
  private readonly logger: ILogger;

  constructor(
    storage: IPreviewStorage,
    getSourceConnection: () => Promise<Connection>,
    uiService: IUIService,
    logger: ILogger
  ) {
    this.storage = storage;
    this.getSourceConnection = getSourceConnection;
    this.uiService = uiService;
    this.logger = logger.child('OrgManager');
  }

  /**
   * Get the current preview org for the source org, or create one if none
   * exists / the existing one is expired or has an invalid token.
   */
  async getOrCreatePreviewOrg(): Promise<PreviewOrgHandle | undefined> {
    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;

    if (!sourceOrgId) {
      this.logger.warn('Source connection is missing orgId; cannot resolve preview org');
      return undefined;
    }

    const records = await this.storage.list();
    const candidates = records.filter(r => r.sourceOrgId === sourceOrgId);

    for (const record of candidates) {
      if (isExpired(record)) {
        this.logger.debug('Preview org has expired', {
          username: record.username,
          expiresAt: record.expiresAt
        });
        continue;
      }

      const probed = await tryProbeConnection(record);
      if (probed) {
        this.logger.info('Returning existing preview org', { username: record.username });
        return { connection: probed, record };
      }
    }

    this.logger.info('Creating a new preview org');
    return await this.uiService.withProgress('Creating a new preview org...', async () => {
      const newRecord = await createOrg(sourceConnection, this.storage, this.logger);
      const connection = await buildConnection(newRecord);
      return { connection, record: newRecord };
    });
  }

  /**
   * Mark every preview org belonging to the current source org as needing a
   * redeploy. Triggered by file watchers on metadata changes.
   */
  async markPreviewOrgDirty(): Promise<void> {
    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
    if (!sourceOrgId) {
      this.logger.debug('No sourceOrgId; nothing to mark dirty');
      return;
    }

    const records = await this.storage.list();
    const matching = records.filter(r => r.sourceOrgId === sourceOrgId);

    if (matching.length === 0) {
      this.logger.debug('No preview org to mark as dirty');
      return;
    }

    for (const record of matching) {
      try {
        await this.storage.save({
          ...record,
          isDeploymentDone: false,
          isPermsetAssignmentDone: false
        });
        this.logger.info('Marked preview org as dirty', { username: record.username });
      } catch (err) {
        const error = err as Error;
        this.logger.warn(`Failed to mark preview org as dirty: ${error.message}`);
      }
    }
  }

  /**
   * Delete every preview org belonging to the current source org.
   * Storage is responsible for cleaning up underlying credentials and metadata.
   */
  async deleteAllPreviewOrgs(): Promise<void> {
    this.logger.info('Deleting all preview orgs');

    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
    if (!sourceOrgId) {
      this.logger.debug('No sourceOrgId; nothing to delete');
      return;
    }

    const records = await this.storage.list();
    const matching = records.filter(r => r.sourceOrgId === sourceOrgId);

    if (matching.length === 0) {
      this.logger.info('No preview orgs to delete');
      return;
    }

    this.logger.info(`Found ${matching.length} preview org(s) to delete`);

    for (const record of matching) {
      try {
        await this.storage.delete(record.orgId);
      } catch (err) {
        const error = err as Error;
        this.logger.warn(`Failed to delete preview org ${record.username}: ${error.message}`);
      }
    }

    this.logger.info(`Deleted ${matching.length} preview org(s)`);
  }
}

/**
 * Build a `Connection` from a persisted preview-org record without touching
 * any host-specific persistence primitive — relies only on the access-token
 * + instance URL stored in the record.
 */
const buildConnection = async (record: PreviewOrgRecord): Promise<Connection> => {
  const authInfo = await AuthInfo.create({
    username: record.username,
    accessTokenOptions: {
      accessToken: record.accessToken,
      instanceUrl: record.instanceUrl
    }
  });
  return await Connection.create({ authInfo });
};

/**
 * Try to build a Connection from the record and probe its access token via
 * `refreshAuth()`. Returns the connection on success, `undefined` on failure.
 */
const tryProbeConnection = async (record: PreviewOrgRecord): Promise<Connection | undefined> => {
  try {
    const connection = await buildConnection(record);
    await connection.refreshAuth();
    return connection;
  } catch {
    return undefined;
  }
};

const isExpired = (record: PreviewOrgRecord): boolean => {
  if (!record.expiresAt) {
    return false;
  }
  const expiration = new Date(record.expiresAt);
  return expiration < new Date();
};
