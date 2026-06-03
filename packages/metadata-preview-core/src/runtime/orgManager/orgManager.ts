import { AuthInfo, Connection } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../sdk/previewStorage';
import {
  PreviewOrgExpiredError,
  PreviewOrgTemporarilyUnavailableError,
  PREVIEW_TEMPORARILY_UNAVAILABLE_CODE,
  PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE
} from '../../sdk/previewOrgErrors';
import { createOrg } from './createOrg';

/** Live credentials for a preview org, used to build a `Connection`. */
interface PreviewOrgCredentials {
  username: string;
  accessToken: string;
  instanceUrl: string;
}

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
 * rebuild a `Connection` from live credentials (which is universal — doesn't
 * touch any auth file system). The reuse path additionally re-reads the
 * `PreviewOrgInfo` Tooling record through the source `Connection`
 * (`sourceConnection.tooling.sobject(...).retrieve(...)`) to obtain a fresh
 * JWT — that's just the Connection, not a new `Org` / `AuthInfo` auth path.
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
      // Cheap advisory pre-filter: skip obviously-dead entries before a Tooling
      // roundtrip. The authoritative liveness check is `fetchFreshCredentials`.
      if (isExpired(record)) {
        this.logger.debug('Preview org has expired', {
          username: record.username,
          expiresAt: record.expiresAt
        });
        continue;
      }

      try {
        // Refresh-on-fetch: re-read the PreviewOrgInfo record via the source
        // connection to obtain the preview-org token.
        const credentials = await fetchFreshCredentials(record, sourceConnection, this.logger);
        const connection = await buildConnection(credentials);

        // Liveness probe. IMPORTANT: today's Tooling API does NOT refresh the
        // token on `retrieve()` — it returns the same token minted once at
        // creation, which has a hard ~12h TTL while the org itself lives ~24h.
        // So in the ~12-24h window `retrieve()` hands back a CREATED record with
        // an EXPIRED token. We must probe it; if it's dead, treat the org as
        // expired so the loop deletes the stale record and recreates (the old
        // behavior). When the server ships token-refresh-on-retrieve, the probe
        // simply always passes and this becomes a cheap no-op — forward-compatible.
        if (!(await isTokenLive(connection))) {
          this.logger.info('Preview-org token is no longer valid; recreating', {
            username: record.username
          });
          throw new PreviewOrgExpiredError('Preview-org access token has expired');
        }

        this.logger.info('Returning existing preview org', { username: record.username });
        return { connection, record };
      } catch (error) {
        if (error instanceof PreviewOrgExpiredError) {
          // The org is gone server-side. Delete the stale local record so the
          // next pass (or the create path below) doesn't keep finding it, then
          // try the next candidate. Tolerate a delete failure (mirrors
          // deleteAllPreviewOrgs / markPreviewOrgDirty) so a stale-file cleanup
          // error doesn't block recreating a working org.
          this.logger.info('Preview org no longer available; deleting stale record', {
            username: record.username
          });
          try {
            await this.storage.delete(record.orgId);
          } catch (deleteErr) {
            const e = deleteErr as Error;
            this.logger.warn(`Failed to delete stale preview org record: ${e.message}`);
          }
          continue;
        }
        // TEMPORARILY_UNAVAILABLE (or any other typed error) must NOT trigger a
        // recreate here — bubble it up so the step-retry layer can decide.
        throw error;
      }
    }

    this.logger.info('Creating a new preview org');
    return await this.uiService.withProgress('Creating a new preview org...', async () => {
      const newRecord = await createOrg(sourceConnection, this.storage, this.logger);
      const connection = await buildConnection({
        username: newRecord.username,
        accessToken: newRecord.accessToken,
        instanceUrl: newRecord.instanceUrl
      });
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
 * Build a `Connection` from preview-org credentials.
 *
 * `@salesforce/core` refuses `AuthInfo.create({ username, accessTokenOptions })`
 * when an auth file for that username already exists on disk — it throws
 * `AuthInfoOverwriteError`. That is exactly the situation here: a host storage
 * implementation (e.g. VS Code's `VSCodePreviewStorage.save`) persists the
 * preview-org auth file before we build the Connection, and the reuse path's
 * `fetchFreshCredentials` works against a username whose auth file is already on
 * disk. So we prefer `AuthInfo.create({ username })` (load existing auth data —
 * what the overwrite error itself prescribes) and only fall back to
 * `accessTokenOptions` when no auth record exists yet (host with no disk-backed
 * auth store, or a first-time in-memory build). This keeps the runtime
 * host-agnostic: it works whether or not the host persisted an auth file.
 */
const buildConnection = async (credentials: PreviewOrgCredentials): Promise<Connection> => {
  let authInfo: AuthInfo;
  try {
    // Preferred path: build from the supplied (freshly re-fetched) token. This
    // is what makes refresh-on-fetch real — the Connection uses the live token,
    // not whatever is cached on disk.
    authInfo = await AuthInfo.create({
      username: credentials.username,
      accessTokenOptions: {
        accessToken: credentials.accessToken,
        instanceUrl: credentials.instanceUrl
      }
    });
  } catch (error) {
    // `@salesforce/core` throws AuthInfoOverwriteError when an auth file for the
    // username already exists (a host storage impl persisted it — e.g. VS Code's
    // VSCodePreviewStorage.save). Recover by loading the existing auth and
    // updating it IN PLACE to the supplied token, so the fresh token still wins
    // (and the on-disk copy stays in sync) rather than reusing a stale one.
    if (error instanceof Error && error.name === 'AuthInfoOverwriteError') {
      authInfo = await AuthInfo.create({ username: credentials.username });
      await authInfo.save({
        accessToken: credentials.accessToken,
        instanceUrl: credentials.instanceUrl
      });
    } else {
      throw error;
    }
  }
  return await Connection.create({ authInfo });
};

/**
 * Liveness probe for a preview-org Connection. `refreshAuth()` hits the org;
 * preview-org JWTs have no refresh token, so this is purely a "is the token
 * still accepted?" check — it succeeds for a live token and throws for an
 * expired/revoked one. Returns `true` if live, `false` otherwise.
 *
 * This guards the ~12-24h window where the org is alive but the once-minted
 * token has hit its hard ~12h TTL and the server does not yet refresh it on
 * `retrieve()`.
 */
const isTokenLive = async (connection: Connection): Promise<boolean> => {
  try {
    await connection.refreshAuth();
    return true;
  } catch {
    return false;
  }
};

/**
 * Refresh-on-fetch: re-read the `PreviewOrgInfo` Tooling record (via the source
 * connection) to obtain a live JWT for the preview org, instead of trusting the
 * cached `~/.sfdx` token.
 *
 * - `Status === 'CREATED'` + non-null `AccessToken` → return FRESH credentials.
 * - `Status === 'EXPIRED'` / HTTP 404 / null token → throw
 *   {@link PreviewOrgExpiredError} (caller deletes the stale record + recreates).
 * - `Status === 'FAILED'` + `ErrorCode === TEMPORARILY_UNAVAILABLE` → throw
 *   {@link PreviewOrgTemporarilyUnavailableError} (caller must NOT recreate).
 * - Today's-API fallback: if `retrieve()` returns no token (the server hasn't
 *   shipped refresh-on-fetch yet), fall back to the cached
 *   `record.accessToken` / `record.instanceUrl`. When the API starts returning
 *   fresh tokens they simply supersede the cache — zero flag, forward-compatible.
 */
const fetchFreshCredentials = async (
  record: PreviewOrgRecord,
  sourceConnection: Connection,
  logger: ILogger
): Promise<PreviewOrgCredentials> => {
  let fetched: Record<string, unknown>;
  try {
    fetched = (await sourceConnection.tooling.sobject('PreviewOrgInfo').retrieve(record.recordId)) as Record<
      string,
      unknown
    >;
  } catch (error) {
    // jsforce raises NOT_FOUND / 404 when the record (and thus the org) is gone.
    if (isNotFound(error)) {
      throw new PreviewOrgExpiredError('Preview org no longer exists', { cause: error });
    }
    throw error;
  }

  const status = fetched.Status as string | undefined;
  const accessToken = fetched.AccessToken as string | null | undefined;
  const loginUrl = fetched.LoginUrl as string | null | undefined;
  const errorCode = fetched.ErrorCode as string | null | undefined;

  if (status === 'EXPIRED') {
    throw new PreviewOrgExpiredError('Preview org has expired', { errorCode: errorCode ?? undefined });
  }

  if (status === 'FAILED') {
    if (errorCode === PREVIEW_TEMPORARILY_UNAVAILABLE_CODE) {
      throw new PreviewOrgTemporarilyUnavailableError(PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE, {
        errorCode: errorCode ?? undefined
      });
    }
    // A permanent FAILED on a previously-CREATED record (server flipped it to a
    // terminal failure) means the org is no longer usable. Treat it as expired
    // so the caller deletes the stale record and recreates — never fall through
    // to the cached-token path and hand back a Connection built on a dead org.
    throw new PreviewOrgExpiredError('Preview org is no longer available', {
      errorCode: errorCode ?? undefined
    });
  }

  if (status === 'CREATED' && accessToken) {
    logger.debug('Using fresh preview-org token from refresh-on-fetch', { username: record.username });
    return {
      username: record.username,
      accessToken,
      instanceUrl: loginUrl ?? record.instanceUrl
    };
  }

  // Today's-API fallback: no fresh token returned. Reuse the cached credentials
  // persisted at create time. A null token on a non-EXPIRED/non-FAILED record
  // means the API simply isn't returning tokens yet — NOT that the org is gone.
  logger.debug('refresh-on-fetch returned no token; falling back to cached credentials', {
    username: record.username
  });
  return {
    username: record.username,
    accessToken: record.accessToken,
    instanceUrl: record.instanceUrl
  };
};

/** True when a jsforce error indicates the record/org is gone (404 / NOT_FOUND). */
const isNotFound = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as Error & { errorCode?: string }).errorCode;
  const httpCode = (error as Error & { httpCode?: number }).httpCode;
  return code === 'NOT_FOUND' || httpCode === 404 || /not\s*found/i.test(error.message);
};

const isExpired = (record: PreviewOrgRecord): boolean => {
  if (!record.expiresAt) {
    return false;
  }
  const expiration = new Date(record.expiresAt);
  return expiration < new Date();
};
