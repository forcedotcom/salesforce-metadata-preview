import { AuthInfo, Connection, matchesOpaqueAccessToken } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../sdk/previewStorage';
import {
  PreviewOrgExpiredError,
  PreviewOrgTemporarilyUnavailableError,
  PREVIEW_TEMPORARILY_UNAVAILABLE_CODE,
  PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE
} from '../../sdk/previewOrgErrors';
import { scrubSecrets } from '../utils/utils';
import { createOrg } from './createOrg';

/** Live credentials for a preview org, used to build a `Connection`. */
interface PreviewOrgCredentials {
  orgId: string;
  username: string;
  accessToken: string;
  instanceUrl: string;
}

export const PREVIEW_ORG_TOKEN_GRACE_MS = 10 * 60 * 1000;
export const PREVIEW_ORG_PROBE_TIMEOUT_MS = 30_000;

/** Outcome of the preview-org token probe (`refreshAuth`), for diagnostics. */
export type LivenessFailureClass =
  | 'auth-rejected'
  | 'auth-rejected-young'
  | 'http-error'
  | 'transport'
  | 'dns'
  | 'timeout'
  | 'unknown';

/**
 * Why a reuse candidate was kept or dropped, for logs and tests. Local and
 * diagnostic only: it never goes on `errorCode`, which carries server codes.
 */
export type PreviewOrgFailureClass =
  | LivenessFailureClass
  | 'missing-token'
  | 'missing-token-young'
  | 'not-found'
  | 'expired'
  | 'failed'
  | 'tooling-unavailable'
  | 'unverified';

type LivenessResult =
  | { kind: 'live'; connection: Connection }
  | { kind: 'expired'; failureClass: 'auth-rejected'; errorCode?: string }
  | { kind: 'indeterminate'; failureClass: Exclude<LivenessFailureClass, 'auth-rejected'>; errorCode?: string };

const TRANSPORT_ERROR_CODES = new Set([
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'ENETUNREACH',
  'EHOSTDOWN'
]);

class UnsafePreviewOrgIdError extends Error {}

/**
 * Reuse could not be decided for a candidate: the org may still be live, so its
 * record is kept and the step-retry layer tries again (retryable). `recordOrgId`
 * lets the final attempt drop exactly this record before recreating.
 */
export class PreviewOrgUnverifiedError extends PreviewOrgTemporarilyUnavailableError {
  readonly recordOrgId: string;
  readonly failureClass: PreviewOrgFailureClass;
  constructor(
    message: string,
    recordOrgId: string,
    failureClass: PreviewOrgFailureClass,
    opts?: { errorCode?: string; cause?: unknown }
  ) {
    super(message, opts);
    this.recordOrgId = recordOrgId;
    this.failureClass = failureClass;
  }
}

/**
 * The source org's Tooling read of the preview-org record failed transiently.
 * Retryable, but never replaced: a new org needs the same source org.
 */
export class PreviewOrgToolingUnavailableError extends PreviewOrgTemporarilyUnavailableError {
  readonly failureClass = 'tooling-unavailable' as const;
}

/** A reuse candidate that is gone or unusable; its record is dropped. */
class PreviewOrgStaleError extends PreviewOrgExpiredError {
  readonly failureClass: PreviewOrgFailureClass;
  constructor(message: string, failureClass: PreviewOrgFailureClass, opts?: { errorCode?: string; cause?: unknown }) {
    super(message, opts);
    this.failureClass = failureClass;
  }
}

/** Options for {@link OrgManager.getOrCreatePreviewOrg}. */
export interface GetOrCreatePreviewOrgOptions {
  /**
   * Final attempt after the step retry: when the existing org still can't be
   * verified (indeterminate liveness / young-org missing token), drop its record
   * and create a fresh org instead of failing. Source-org (Tooling) failures
   * still propagate — a recreate needs the same source org.
   */
  recreateIfUnverified?: boolean;
}

/**
 * A usable preview-org Connection paired with its persisted record, so callers
 * can read pipeline state (`isDeploymentDone`, etc.) without re-reading storage.
 */
export interface PreviewOrgHandle {
  connection: Connection;
  record: PreviewOrgRecord;
}

/**
 * Manages a preview org's lifecycle: reuse an existing org for the source org,
 * or create one when none is usable.
 *
 * Record persistence is the host's concern (via `IPreviewStorage`), and source-org
 * access comes from the injected `getSourceConnection` callback. The only direct
 * `@salesforce/core` use is `buildConnection`, which builds an in-memory
 * `Connection` from the access token without touching any auth store (see its
 * doc for the synthetic-opaque-username mechanism) — so the runtime never assumes
 * a writable `~/.sfdx`.
 */
export class OrgManager {
  public readonly storage: IPreviewStorage;
  private readonly getSourceConnection: () => Promise<Connection>;
  private readonly uiService: IUIService;
  private readonly logger: ILogger;
  private readonly projectId: string | undefined;
  private readonly probeTimeoutMs: number;

  constructor(
    storage: IPreviewStorage,
    getSourceConnection: () => Promise<Connection>,
    uiService: IUIService,
    logger: ILogger,
    projectId?: string,
    probeTimeoutMs: number = PREVIEW_ORG_PROBE_TIMEOUT_MS
  ) {
    this.storage = storage;
    this.getSourceConnection = getSourceConnection;
    this.uiService = uiService;
    this.logger = logger.child('OrgManager');
    this.projectId = projectId;
    this.probeTimeoutMs = probeTimeoutMs;
  }

  private matchesProject(record: PreviewOrgRecord): boolean {
    return record.projectId === this.projectId;
  }

  /**
   * Reuse an existing, live preview org for the current source org + project.
   * This is the reuse half of {@link getOrCreatePreviewOrg} — it NEVER creates.
   * A read-only caller (e.g. `resolveAppUrl`) uses it directly so a missing org
   * fails fast instead of silently kicking off a 15-30 min org clone.
   *
   * Runs the authoritative liveness check per candidate (`fetchFreshCredentials`
   * + `probeLiveness`), dropping only records confirmed stale. A typed error other
   * than {@link PreviewOrgExpiredError} (e.g. TEMPORARILY_UNAVAILABLE) bubbles up
   * for the caller to decide — it must not be swallowed as "no reusable org".
   *
   * Always returns the resolved `sourceConnection`, with `handle` present only
   * when a reusable org was found (otherwise `handle` is undefined — the two
   * fields are independent). The connection is surfaced deliberately: this method
   * already pays for a `getSourceConnection()` call to look up the source orgId,
   * so it hands that connection back to let {@link getOrCreatePreviewOrg} reuse
   * it on the create path instead of fetching a second one.
   *
   * @param onResolved Optional callback fired on the reuse path with the resolved
   *   record, so a caller can compute the dynamic stage plan (M) and emit the
   *   "Reusing..." org stage.
   * @param onSourceOrgResolved Optional callback fired the moment the source org
   *   id is resolved (before any create/reuse work that might fail), so a caller
   *   can capture it even when the run later fails before a preview org exists.
   * @param unverified Optional set, passed only on the final attempt after the
   *   step retry. When given, a candidate that still can't be verified is added
   *   to it and skipped instead of failing the call, so the caller can replace
   *   it. When omitted, such a candidate throws a retryable error.
   * @returns `sourceConnection` always; `handle` when a live org was reused.
   */
  async getExistingPreviewOrg(
    onResolved?: (resolution: { isReuse: boolean; record?: PreviewOrgRecord }) => void,
    onSourceOrgResolved?: (sourceOrgId: string) => void,
    unverified?: Set<string>
  ): Promise<{ handle?: PreviewOrgHandle; sourceConnection: Connection }> {
    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;

    if (!sourceOrgId) {
      this.logger.warn('Source connection is missing orgId; cannot resolve preview org');
      return { sourceConnection };
    }

    // Surface the source org id the instant it's known, before any create/reuse
    // work that could fail (see the onSourceOrgResolved param).
    onSourceOrgResolved?.(sourceOrgId);

    const records = await this.storage.list();
    const candidates = records.filter(r => r.sourceOrgId === sourceOrgId && this.matchesProject(r));

    for (const record of candidates) {
      // Cheap pre-filter to skip obviously-expired entries before a Tooling
      // roundtrip; `fetchFreshCredentials` is the authoritative liveness check.
      if (isExpired(record)) {
        this.logger.debug('Preview org has expired', {
          username: record.username,
          expiresAt: record.expiresAt
        });
        continue;
      }

      try {
        const credentials = await fetchFreshCredentials(record, sourceConnection, this.logger);
        const liveness = await probeLiveness(credentials, record, this.probeTimeoutMs);

        if (liveness.kind === 'expired') {
          this.logger.info('Preview-org token could not authenticate; dropping stale record', {
            username: record.username,
            failureClass: liveness.failureClass,
            errorCode: safeLogValue(liveness.errorCode)
          });
          throw new PreviewOrgStaleError('Preview-org access token is no longer valid', liveness.failureClass, {
            errorCode: serverErrorCode(liveness.errorCode)
          });
        }
        if (liveness.kind === 'indeterminate') {
          this.logger.info('Preview org liveness indeterminate; keeping record', {
            username: record.username,
            failureClass: liveness.failureClass,
            errorCode: safeLogValue(liveness.errorCode)
          });
          throw new PreviewOrgUnverifiedError(
            'Preview org could not be verified; try again shortly',
            record.orgId,
            liveness.failureClass,
            { errorCode: serverErrorCode(liveness.errorCode) }
          );
        }
        const connection = liveness.connection;

        this.logger.info('Returning existing preview org', { username: record.username });
        // Reuse path: the record (with its done-flags) is known, so the caller
        // can compute M and emit the "Reusing..." org stage. This MUST fire so
        // the stepper doesn't hang at stage 0 on a warm org.
        onResolved?.({ isReuse: true, record });
        return { handle: { connection, record }, sourceConnection };
      } catch (error) {
        if (error instanceof UnsafePreviewOrgIdError) {
          throw error;
        }
        if (unverified && error instanceof PreviewOrgUnverifiedError) {
          // Final attempt: remember it and try later candidates; the caller drops
          // these records once a replacement exists (never deleted here).
          unverified.add(error.recordOrgId);
          continue;
        }
        if (error instanceof PreviewOrgExpiredError) {
          // Drop the stale record so later passes don't keep finding it, then
          // try the next candidate. A delete failure shouldn't block reuse of a
          // later working candidate, so it's tolerated.
          this.logger.info('Preview org no longer available; deleting stale record', {
            username: record.username,
            failureClass: error instanceof PreviewOrgStaleError ? error.failureClass : 'expired',
            errorCode: safeLogValue(error.errorCode)
          });
          try {
            await this.storage.delete(record.orgId);
          } catch (deleteErr) {
            const e = deleteErr as Error;
            this.logger.warn(`Failed to delete stale preview org record: ${scrubSecrets(e.message)}`);
          }
          continue;
        }
        // TEMPORARILY_UNAVAILABLE (and any other typed error) bubbles up for the
        // caller to decide — it must not be swallowed as "no reusable org".
        throw error;
      }
    }

    // No reusable candidate. This method never creates — the caller decides
    // whether to create (getOrCreatePreviewOrg) or fail (a read-only resolve).
    return { sourceConnection };
  }

  /**
   * Get the current preview org for the source org, or create one if none
   * exists / the existing one is expired or has an invalid token.
   *
   * @param onResolved Optional callback fired the moment the create-vs-reuse
   *   decision is made — on the reuse path with the resolved record, and on the
   *   create path BEFORE the heavy create/poll work with `record: undefined`
   *   (a brand-new org). It lets the caller compute the dynamic stage plan (M)
   *   and emit the org progress stage with the correct total on both paths.
   */
  async getOrCreatePreviewOrg(
    onResolved?: (resolution: { isReuse: boolean; record?: PreviewOrgRecord }) => void,
    onSourceOrgResolved?: (sourceOrgId: string) => void,
    options: GetOrCreatePreviewOrgOptions = {}
  ): Promise<PreviewOrgHandle | undefined> {
    // On the final attempt, unverified candidates are skipped (collected here)
    // instead of failing the run, so a fresh org replaces them below.
    const unverified = options.recreateIfUnverified ? new Set<string>() : undefined;
    const existing = await this.getExistingPreviewOrg(onResolved, onSourceOrgResolved, unverified);
    const { handle, sourceConnection } = existing;
    if (handle) {
      return handle;
    }

    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
    // getExistingPreviewOrg already logged + returned undefined for a missing
    // sourceOrgId; guard here too so we never create an org we can't key.
    if (!sourceOrgId) {
      return undefined;
    }

    this.logger.info('Creating a new preview org');
    // Create path: no record yet, but a brand-new org always needs deploy (and
    // perms when enabled), so the caller computes M with both done-flags false.
    // Fired BEFORE the heavy create/poll work so the org stage shows promptly.
    onResolved?.({ isReuse: false, record: undefined });
    return await this.uiService.withProgress('Creating a new preview org...', async () => {
      const { record: newRecord, accessToken } = await createOrg(
        sourceConnection,
        this.storage,
        this.logger,
        this.projectId
      );
      const connection = await buildConnection({
        orgId: newRecord.orgId,
        username: newRecord.username,
        accessToken,
        instanceUrl: newRecord.instanceUrl
      });
      if (unverified && unverified.size > 0) {
        await this.dropUnverified(unverified);
      }
      return { connection, record: newRecord };
    });
  }

  /**
   * Best-effort removal of records that stayed unverifiable through the step
   * retry, run only after their replacement exists. A failed delete is logged
   * and tolerated; the replacement is already usable.
   */
  private async dropUnverified(orgIds: Set<string>): Promise<void> {
    for (const orgId of orgIds) {
      this.logger.info('Preview org still unverified after retry; replaced it', { failureClass: 'unverified' });
      try {
        await this.storage.delete(orgId);
      } catch (deleteErr) {
        const e = deleteErr as Error;
        this.logger.warn(`Failed to delete unverified preview org record: ${scrubSecrets(e.message)}`);
      }
    }
  }

  /**
   * Whether a reusable preview org already exists for the current source org +
   * project, judged by the persisted record alone — no network round-trip.
   *
   * This is the cheap reuse pre-filter from {@link getOrCreatePreviewOrg} (matching
   * source org + project, not clock-expired) WITHOUT the authoritative Tooling
   * liveness probe (`fetchFreshCredentials` + `probeLiveness`). It exists so a caller
   * can decide up front whether to offer "open an existing org" vs "create one"
   * without paying for an HTTP round-trip on a UI-blocking path.
   *
   * The tradeoff is a rare, self-healing false positive: a record that is fresh by
   * the clock but whose token was rotated server-side reads as valid here, yet the
   * real open path (`getOrCreatePreviewOrg`) runs the full liveness check and
   * replaces the org when it is confirmed gone (or, when the check is
   * inconclusive, after the step retry). The authoritative check therefore stays where
   * it matters — on the actual open — and this query never blocks on the network.
   */
  async hasValidPreviewOrg(): Promise<boolean> {
    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
    if (!sourceOrgId) {
      return false;
    }
    const records = await this.storage.list();
    return records.some(r => r.sourceOrgId === sourceOrgId && this.matchesProject(r) && !isExpired(r));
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
    const matching = records.filter(r => r.sourceOrgId === sourceOrgId && this.matchesProject(r));

    if (matching.length === 0) {
      this.logger.debug('No preview org to mark as dirty');
      return;
    }

    for (const record of matching) {
      try {
        await this.storage.save({
          ...record,
          isDeploymentDone: false,
          isPermsetAssignmentDone: false,
          isSeedDone: false
        });
        this.logger.info('Marked preview org as dirty', { username: record.username });
      } catch (err) {
        const error = err as Error;
        this.logger.warn(`Failed to mark preview org as dirty: ${scrubSecrets(error.message)}`);
      }
    }
  }

  /**
   * Delete every preview org belonging to the current source org.
   * Storage is responsible for cleaning up the persisted record.
   *
   * Returns the number of matching preview orgs torn down (0 when there were
   * none, or when the source org id couldn't be resolved) plus the resolved
   * `sourceOrgId` (present whenever the source org resolved, so a caller can
   * attribute the teardown to that org for support triage). A caller reads
   * `count` to tell whether a delete actually invalidated a reusable org.
   */
  async deleteAllPreviewOrgs(): Promise<{ count: number; sourceOrgId?: string }> {
    this.logger.info('Deleting all preview orgs');

    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
    if (!sourceOrgId) {
      this.logger.debug('No sourceOrgId; nothing to delete');
      return { count: 0 };
    }

    const records = await this.storage.list();
    const matching = records.filter(r => r.sourceOrgId === sourceOrgId && this.matchesProject(r));

    if (matching.length === 0) {
      this.logger.info('No preview orgs to delete');
      return { count: 0, sourceOrgId };
    }

    this.logger.info(`Found ${matching.length} preview org(s) to delete`);

    let deleted = 0;
    for (const record of matching) {
      try {
        await this.storage.delete(record.orgId);
        deleted++;
      } catch (err) {
        const error = err as Error;
        this.logger.warn(`Failed to delete preview org ${record.username}: ${scrubSecrets(error.message)}`);
      }
    }

    // Count only successful deletes: the loop swallows a delete failure, so
    // returning matching.length would report a teardown that never happened and
    // the host would emit preview.orgInvalidated for an org still reusable.
    // count > 0 therefore still means at least one org was actually torn down.
    this.logger.info(`Deleted ${deleted} of ${matching.length} preview org(s)`);
    return { count: deleted, sourceOrgId };
  }
}

/**
 * Build an in-memory `Connection` from preview-org credentials without touching
 * any auth store, so the runtime never needs a writable `~/.sfdx` (a server host
 * may have none, and concurrent tenants would race on shared auth files).
 *
 * The trick: hand `AuthInfo.create` a SYNTHETIC opaque-shaped username built from
 * the orgId (`<orgId>!preview`) rather than the access token. That shape matches
 * `matchesOpaqueAccessToken`, so `@salesforce/core` takes its "use this for auth
 * and don't persist" branch — no `retrieveUserInfo` network call, no
 * `determineOrg`. We then `update()` (in-memory only; it never writes to disk)
 * with the REAL token, so the Connection authenticates with the real JWT.
 *
 * Because `username` stays opaque-shaped, every later `save()` — `determineOrg`
 * from `Org.create`, `retrieveMaxApiVersion` from a deploy — hits the opaque
 * guard in `AuthInfo.save` and no-ops, so NO `~/.sfdx/<username>.json` is ever
 * written. (The previous token-as-username form did not match the regex and fell
 * through to `retrieveUserInfo → save`, leaking the token to disk.)
 *
 * If the orgId is somehow not 00D-shaped the synthetic username wouldn't match
 * the opaque guard, so the no-persist trick breaks; we throw rather than fall
 * through to `retrieveUserInfo → save` and re-leak the token by using it as the
 * username.
 */
const buildConnection = async (credentials: PreviewOrgCredentials): Promise<Connection> => {
  const syntheticUsername = `${credentials.orgId}!preview`;
  if (!matchesOpaqueAccessToken(syntheticUsername)) {
    throw new UnsafePreviewOrgIdError(
      `Cannot build a non-persisting preview Connection: orgId "${credentials.orgId}" is not a valid 00D-prefixed id`
    );
  }

  const authInfo = await AuthInfo.create({ username: syntheticUsername });
  // Overwrites the placeholder token with the real one IN MEMORY only.
  authInfo.update({
    accessToken: credentials.accessToken,
    instanceUrl: credentials.instanceUrl
  });
  return await Connection.create({ authInfo });
};

/**
 * Liveness probe for a preview-org Connection. Connection construction and
 * refreshAuth together have a deadline. Errors are classified from structured
 * library fields only, never message text.
 */
const probeLiveness = async (
  credentials: PreviewOrgCredentials,
  record: PreviewOrgRecord,
  timeoutMs: number
): Promise<LivenessResult> => {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ kind: 'timeout' }>(resolve => {
    timeoutHandle = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
  });
  const probe = (async (): Promise<{ kind: 'result'; connection: Connection } | { kind: 'error'; error: unknown }> => {
    try {
      const connection = await buildConnection(credentials);
      await connection.refreshAuth();
      return { kind: 'result', connection };
    } catch (error) {
      if (error instanceof UnsafePreviewOrgIdError) {
        throw error;
      }
      return { kind: 'error', error };
    }
  })();

  try {
    const outcome = await Promise.race([probe, timeout]);
    if (outcome.kind === 'timeout') {
      return { kind: 'indeterminate', failureClass: 'timeout' };
    }
    if (outcome.kind === 'result') {
      return { kind: 'live', connection: outcome.connection };
    }
    return classifyLivenessError(outcome.error, record, Date.now);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
};

const classifyLivenessError = (
  error: unknown,
  record: PreviewOrgRecord,
  now: () => number
): Exclude<LivenessResult, { kind: 'live' }> => {
  const fields =
    error instanceof Error
      ? (error as Error & {
          errorCode?: unknown;
          code?: unknown;
          cause?: { code?: unknown };
        })
      : undefined;
  const errorCode = typeof fields?.errorCode === 'string' ? fields.errorCode : undefined;

  if (fields?.name === 'DomainNotFoundError') {
    return { kind: 'indeterminate', failureClass: 'dns', errorCode };
  }
  if (errorCode === 'INVALID_SESSION_ID') {
    return isPastGrace(record, now)
      ? { kind: 'expired', failureClass: 'auth-rejected', errorCode }
      : { kind: 'indeterminate', failureClass: 'auth-rejected-young', errorCode };
  }
  const hasTransportCode =
    (typeof fields?.cause?.code === 'string' && TRANSPORT_ERROR_CODES.has(fields.cause.code)) ||
    (typeof fields?.code === 'string' && TRANSPORT_ERROR_CODES.has(fields.code));
  if (
    hasTransportCode &&
    (error instanceof TypeError || (fields?.name === 'FetchError' && typeof fields.code === 'string'))
  ) {
    return { kind: 'indeterminate', failureClass: 'transport', errorCode };
  }
  if (errorCode) {
    return { kind: 'indeterminate', failureClass: 'http-error', errorCode };
  }
  return { kind: 'indeterminate', failureClass: 'unknown' };
};

/**
 * True when the record is older than {@link PREVIEW_ORG_TOKEN_GRACE_MS}. A missing
 * or unparseable `createdAt` counts as old, so legacy records keep the
 * pre-grace (expire-and-replace) behavior.
 */
const isPastGrace = (record: PreviewOrgRecord, now: () => number = Date.now): boolean => {
  const createdAt = record.createdAt ? Date.parse(record.createdAt) : Number.NaN;
  return !Number.isFinite(createdAt) || now() - createdAt >= PREVIEW_ORG_TOKEN_GRACE_MS;
};

/**
 * A source-org Tooling read that failed transiently (transport, timeout, DNS, or
 * an HTTP 5xx after jsforce's own retries: a gateway `ERROR_HTTP_5xx` or a
 * Salesforce 5xx code). Auth/permission rejections of the
 * SOURCE session are not transient and stay non-retryable. Structured fields
 * only, never message text.
 */
const isTransientToolingError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  const fields = error as Error & { errorCode?: unknown; code?: unknown; cause?: { code?: unknown } };
  if (fields.name === 'DomainNotFoundError') {
    return true;
  }
  const codes = [fields.code, fields.cause?.code].filter((c): c is string => typeof c === 'string');
  if (codes.some(c => TRANSPORT_ERROR_CODES.has(c))) {
    return true;
  }
  if (typeof fields.errorCode !== 'string') {
    return false;
  }
  // jsforce synthesizes ERROR_HTTP_5xx only when the body has no parseable
  // message (gateway/HTML pages). A 5xx with a structured Salesforce body keeps
  // the server's own code, and jsforce errors carry no HTTP status, so match the
  // Salesforce codes that come with a 5xx as well.
  return /^ERROR_HTTP_5\d\d$/.test(fields.errorCode) || TRANSIENT_SERVER_ERROR_CODES.has(fields.errorCode);
};

/** Salesforce API error codes returned with an HTTP 5xx (server-side, transient). */
const TRANSIENT_SERVER_ERROR_CODES = new Set([
  'UNKNOWN_EXCEPTION',
  'SERVER_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_SERVER_ERROR',
  'REQUEST_RUNNING_TOO_LONG'
]);

/**
 * A server-provided error code, or undefined. `errorCode` reaches hosts and their
 * telemetry, so only an UPPER_SNAKE code from the response qualifies: never a
 * local class or free text.
 */
const serverErrorCode = (code: unknown): string | undefined =>
  typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : undefined;

const safeLogValue = (value?: string): string | undefined =>
  value === undefined
    ? undefined
    : scrubSecrets(value).replace(/00D[A-Za-z0-9]{12,15}![A-Za-z0-9._+/=-]+/g, 'REDACTED');

/**
 * Re-read the `PreviewOrgInfo` Tooling record (via the source connection) to get
 * a live JWT for the preview org. The record carries no token, so a live token
 * from `retrieve(recordId)` is the only credential source.
 *
 * - `CREATED` + non-null `AccessToken` → fresh credentials.
 * - `EXPIRED` / HTTP 404 → {@link PreviewOrgExpiredError} (caller deletes the
 *   stale record and recreates).
 * - `FAILED` + `TEMPORARILY_UNAVAILABLE` → {@link PreviewOrgTemporarilyUnavailableError}
 *   (caller must NOT recreate).
 * - No live token returned → {@link PreviewOrgExpiredError} (`missing-token`)
 *   for a record past the token grace period; there is no cached fallback.
 *   Within the grace period the token may simply not be minted yet, so the
 *   record is kept and the error is retryable ({@link PreviewOrgUnverifiedError}).
 * - A transient source-org Tooling failure (transport, DNS, 5xx) →
 *   {@link PreviewOrgTemporarilyUnavailableError} (`tooling-unavailable`); the
 *   record is kept. Other source-org errors (e.g. a rejected source session)
 *   propagate unchanged.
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
      throw new PreviewOrgStaleError('Preview org no longer exists', 'not-found', { cause: error });
    }
    if (isTransientToolingError(error)) {
      const code =
        (error as Error & { errorCode?: unknown; code?: unknown }).errorCode ?? (error as { code?: unknown }).code;
      logger.info('Preview org credentials temporarily unavailable; keeping record', {
        username: record.username,
        failureClass: 'tooling-unavailable',
        errorCode: safeLogValue(typeof code === 'string' ? code : undefined)
      });
      // `errorCode` stays the server's code (when it is one); the local class
      // lives on the error type.
      throw new PreviewOrgToolingUnavailableError(PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE, {
        errorCode: serverErrorCode((error as Error & { errorCode?: unknown }).errorCode),
        cause: error
      });
    }
    throw error;
  }

  const status = fetched.Status as string | undefined;
  const accessToken = fetched.AccessToken as string | null | undefined;
  const loginUrl = fetched.LoginUrl as string | null | undefined;
  const errorCode = fetched.ErrorCode as string | null | undefined;

  if (status === 'EXPIRED') {
    throw new PreviewOrgStaleError('Preview org has expired', 'expired', { errorCode: errorCode ?? undefined });
  }

  if (status === 'FAILED') {
    if (errorCode === PREVIEW_TEMPORARILY_UNAVAILABLE_CODE) {
      throw new PreviewOrgTemporarilyUnavailableError(PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE, {
        errorCode: errorCode ?? undefined
      });
    }
    // A terminal FAILED means the org is unusable — treat it as expired (delete +
    // recreate) rather than handing back a Connection built on a dead org.
    throw new PreviewOrgStaleError('Preview org is no longer available', 'failed', {
      errorCode: errorCode ?? undefined
    });
  }

  if (status === 'CREATED' && accessToken) {
    logger.debug('Using fresh preview-org token from refresh-on-fetch', { username: record.username });
    return {
      orgId: record.orgId,
      username: record.username,
      accessToken,
      instanceUrl: loginUrl ?? record.instanceUrl
    };
  }

  // No usable token. Within the grace period the token may not be minted yet,
  // so keep the record and let the step retry decide; otherwise it is expired.
  if (!isPastGrace(record)) {
    logger.info('Preview org token not available yet; keeping record', {
      username: record.username,
      failureClass: 'missing-token-young',
      errorCode: safeLogValue(errorCode ?? undefined)
    });
    throw new PreviewOrgUnverifiedError(
      'Preview org token is not available yet; try again shortly',
      record.orgId,
      'missing-token-young',
      { errorCode: serverErrorCode(errorCode) }
    );
  }
  throw new PreviewOrgStaleError('Preview org did not return a usable token', 'missing-token', {
    errorCode: errorCode ?? undefined
  });
};

/**
 * True only when the error carries a structured 404 / NOT_FOUND code.
 *
 * Keys off the structured `errorCode`/`httpCode`, never the message text: a
 * transient transport error (e.g. Node's `getaddrinfo ENOTFOUND`) would match a
 * `/not found/i` regex and get misclassified as a gone org, triggering a
 * destructive delete + recreate of a still-live preview org.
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
