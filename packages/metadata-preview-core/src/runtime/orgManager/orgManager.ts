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
 * `getSourceConnection` callback for source-org access. Its direct
 * `@salesforce/core` use is intentionally non-persisting: `buildConnection`
 * mints an in-memory `Connection` from the live access token (no auth file
 * read or write — see its JSDoc), and the reuse path uses `Connection`
 * (`sourceConnection.tooling…retrieve(...)` to re-read the `PreviewOrgInfo`
 * record, and `refreshAuth()` as a liveness probe). No `AuthInfo.save()`,
 * `Org.create`, or auth-file access happens here — credential persistence is
 * the host's `IPreviewStorage` concern, so the runtime stays host-agnostic and
 * never assumes a writable global auth store.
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

        // Build + liveness-probe the connection. IMPORTANT: today's Tooling API
        // does NOT refresh the token on `retrieve()` — it returns the same token
        // minted once at creation (hard ~2h TTL) while the org lives ~24h. So in
        // the post-TTL window `retrieve()` hands back a CREATED record with an
        // EXPIRED token. Two things can then reject that dead token:
        //   1. `buildConnection` itself — `@salesforce/core` makes a network
        //      identity (`userinfo`) call while constructing from a JWT, which
        //      throws `AuthCodeUsernameRetrievalError` for an expired token.
        //   2. the explicit `refreshAuth` liveness probe.
        // Either way the org is alive but un-authable, so we treat it as expired:
        // delete the stale record and recreate (the original behavior). When the
        // server ships token-refresh-on-retrieve, both checks pass and this is a
        // cheap no-op — forward-compatible.
        let connection: Connection;
        try {
          connection = await buildConnection(credentials);
          if (!(await isTokenLive(connection))) {
            throw new PreviewOrgExpiredError('Preview-org access token has expired');
          }
        } catch (buildError) {
          if (buildError instanceof PreviewOrgExpiredError) {
            throw buildError;
          }
          // A construction failure here means the re-fetched token can't
          // authenticate (expired / rejected by the identity endpoint). Treat
          // it as an expired org so the catch below recreates, rather than
          // surfacing a cryptic `@salesforce/core` auth error to the user.
          this.logger.info('Preview-org token could not authenticate; recreating', {
            username: record.username,
            reason: buildError instanceof Error ? buildError.message : String(buildError)
          });
          throw new PreviewOrgExpiredError('Preview-org access token is no longer valid', { cause: buildError });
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
 * Build a `Connection` from preview-org credentials WITHOUT touching any
 * persistent auth store.
 *
 * The runtime is host-agnostic: it must not assume a writable global `~/.sfdx`
 * exists (a server host like App Studio's Fastify service may have none, and
 * concurrent tenants sharing one process would race on the same files). So we
 * pass the access token AS the `username`, which routes `@salesforce/core`
 * down its dedicated "use the token for auth and don't persist" branch
 * (`AuthInfo.init` → `matchesOpaqueAccessToken`): it populates accessToken /
 * instanceUrl / orgId entirely in memory, never calls `AuthInfo.save()`, and
 * never reads or writes an auth file. (Passing a real `username` alongside
 * `accessTokenOptions` is what previously forced a disk write and the
 * `AuthInfoOverwriteError` recovery dance — both gone now.)
 *
 * Credential persistence, if a host wants it, is the host's `IPreviewStorage`
 * responsibility (e.g. VS Code's adapter writes `~/.sfdx`); core stays neutral.
 *
 * NOTE: a Connection built this way reports the ACCESS TOKEN from
 * `getUsername()`, not the human username. Callers needing the real username
 * (logging, permset assignment) must use `record.username`, never
 * `connection.getUsername()`.
 */
const buildConnection = async (credentials: PreviewOrgCredentials): Promise<Connection> => {
  // Pass the access token as BOTH the username and the accessToken: `@salesforce/core`
  // keys the "don't persist" branch off the username matching its opaque-access-token
  // shape (`00D…!…`), and a Salesforce session token has exactly that shape. With no
  // real username supplied, the overwrite-guard (`username && authOptions` → hasFile)
  // can't match a stored auth file, so it neither writes nor throws.
  const authInfo = await AuthInfo.create({
    username: credentials.accessToken,
    accessTokenOptions: {
      accessToken: credentials.accessToken,
      instanceUrl: credentials.instanceUrl
    }
  });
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
 * token cached in `IPreviewStorage` (`record.accessToken`).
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

/**
 * True when a jsforce error indicates the record/org is genuinely gone
 * (structured 404 / NOT_FOUND only).
 *
 * Deliberately keys off the STRUCTURED `errorCode`/`httpCode`, never the message
 * text. A message-regex fallback (e.g. `/not\s*found/i`) is unsafe here: a
 * transient transport error like Node's DNS failure `getaddrinfo ENOTFOUND …`
 * or a proxy "host not found" would match it, get misclassified as a gone org,
 * and trigger a DESTRUCTIVE delete + recreate of a still-live preview org. Only
 * the structured codes reliably mean "the record/org no longer exists".
 */
const isNotFound = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as Error & { errorCode?: string }).errorCode;
  const httpCode = (error as Error & { httpCode?: number }).httpCode;
  return code === 'NOT_FOUND' || httpCode === 404;
};

const isExpired = (record: PreviewOrgRecord): boolean => {
  if (!record.expiresAt) {
    return false;
  }
  const expiration = new Date(record.expiresAt);
  return expiration < new Date();
};
