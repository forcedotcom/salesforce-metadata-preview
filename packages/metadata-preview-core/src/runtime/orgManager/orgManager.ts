import { AuthInfo, Connection, matchesOpaqueAccessToken } from '@salesforce/core';
import { ILogger } from '../../sdk/logger';
import { IUIService } from '../../sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../sdk/previewStorage';
import {
  SObjectInput,
  PreviewOrgWriteResult,
  PreviewOrgWriteResponse,
  PreviewOrgWriteError
} from '../../sdk/previewOrgWrite';
import {
  PreviewOrgExpiredError,
  PreviewOrgTemporarilyUnavailableError,
  PREVIEW_TEMPORARILY_UNAVAILABLE_CODE,
  PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE
} from '../../sdk/previewOrgErrors';
import { scrubSecrets } from '../utils/utils';
import { createOrg } from './createOrg';

/**
 * Salesforce's SObject Collections `create`/`upsert` accept at most 200 records
 * per call; jsforce rejects (or the API 400s) a larger array. `writeRecords`
 * therefore slices any input into chunks of this size and issues one DML call
 * per chunk, so a caller can hand `writeToPreviewOrg` an arbitrarily large
 * record set without knowing the platform ceiling.
 */
const MAX_RECORDS_PER_CALL = 200;

/** Which DML `writeToPreviewOrg` issues for a given object type's records. */
type WriteOperation = 'insert' | 'upsert';

/** Live credentials for a preview org, used to build a `Connection`. */
interface PreviewOrgCredentials {
  orgId: string;
  username: string;
  accessToken: string;
  instanceUrl: string;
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

  constructor(
    storage: IPreviewStorage,
    getSourceConnection: () => Promise<Connection>,
    uiService: IUIService,
    logger: ILogger,
    projectId?: string
  ) {
    this.storage = storage;
    this.getSourceConnection = getSourceConnection;
    this.uiService = uiService;
    this.logger = logger.child('OrgManager');
    this.projectId = projectId;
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
   * + `isTokenLive`), dropping any stale record it finds. A typed error other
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
   * @returns `sourceConnection` always; `handle` when a live org was reused.
   */
  async getExistingPreviewOrg(
    onResolved?: (resolution: { isReuse: boolean; record?: PreviewOrgRecord }) => void
  ): Promise<{ handle?: PreviewOrgHandle; sourceConnection: Connection }> {
    const sourceConnection = await this.getSourceConnection();
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;

    if (!sourceOrgId) {
      this.logger.warn('Source connection is missing orgId; cannot resolve preview org');
      return { sourceConnection };
    }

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

        // The preview-org token has a ~2h TTL while the org lives ~24h. The
        // server-side refresh job re-mints the token into the PreviewOrgInfo
        // record, but if `retrieve()` ever hands back an expired token,
        // `buildConnection` (a JWT identity call rejects it) or the `refreshAuth`
        // probe will reject it. Either way, treat it as expired (drop the stale
        // record) rather than surfacing a raw auth error.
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
          this.logger.info('Preview-org token could not authenticate; dropping stale record', {
            username: record.username,
            // Library error messages are out of our control; scrub any embedded token.
            reason: scrubSecrets(buildError instanceof Error ? buildError.message : String(buildError))
          });
          throw new PreviewOrgExpiredError('Preview-org access token is no longer valid', { cause: buildError });
        }

        this.logger.info('Returning existing preview org', { username: record.username });
        // Reuse path: the record (with its done-flags) is known, so the caller
        // can compute M and emit the "Reusing..." org stage. This MUST fire so
        // the stepper doesn't hang at stage 0 on a warm org.
        onResolved?.({ isReuse: true, record });
        return { handle: { connection, record }, sourceConnection };
      } catch (error) {
        if (error instanceof PreviewOrgExpiredError) {
          // Drop the stale record so later passes don't keep finding it, then
          // try the next candidate. A delete failure shouldn't block reuse of a
          // later working candidate, so it's tolerated.
          this.logger.info('Preview org no longer available; deleting stale record', {
            username: record.username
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
    onResolved?: (resolution: { isReuse: boolean; record?: PreviewOrgRecord }) => void
  ): Promise<PreviewOrgHandle | undefined> {
    const { handle, sourceConnection } = await this.getExistingPreviewOrg(onResolved);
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
      return { connection, record: newRecord };
    });
  }

  /**
   * Write records for one or more SObject types into the current live preview
   * org for data seeding, upserting the records that carry an `Id` and inserting
   * those that do not.
   *
   * Reuses the exact liveness logic of {@link getOrCreatePreviewOrg} (via
   * {@link getExistingPreviewOrg}), but NEVER creates an org: if none is
   * currently live for the source org, throws instead of silently spinning one
   * up. Writes through the org's non-persisting {@link Connection} — no CLI, and
   * the access token is never surfaced to the caller.
   *
   * **Upsert-or-insert semantics.** The decision is made PER RECORD from the
   * record itself — this never queries the org for existing rows:
   * - a record WITH an `Id` → `upsert` keyed on `Id` (the row with that `Id` is
   *   updated in place, or created if it doesn't exist).
   * - a record WITHOUT an `Id` → plain `create` (insert) of a new row.
   *
   * A single type's `groups` entry may freely mix the two — they are partitioned
   * internally and each partition is written with its own operation. This never
   * deletes: rows the caller doesn't reference by `Id` are left untouched.
   *
   * **Order.** Types are written in FORWARD `groups` order so parents are written
   * before children. Cross-type lookup wiring within a child's records still
   * requires the caller to seed in separate calls (parents first, capture ids,
   * build children) — batching independent types into one `groups` map does not
   * let a child in the same map reference a parent written in that same call.
   *
   * **Unbounded input:** each type's records may be any length — they are chunked
   * internally into ≤{@link MAX_RECORDS_PER_CALL}-record calls to respect the
   * platform's per-call ceiling — so callers never pre-slice.
   *
   * **Tool-level retry:** any record that fails the first write is collected and
   * re-attempted once automatically (via the same operation). The final result
   * reflects that retry and flags the record with `retried: true`, absorbing
   * transient failures (row locks, `UNABLE_TO_LOCK_ROW`).
   *
   * @param groups - Map of SObject API name → records to write for that type.
   *   Iteration order defines write order (see **Order** above).
   * @returns The live preview org's `orgId` plus a map of the same SObject API
   *   names → one {@link PreviewOrgWriteResult} per input record for that type,
   *   in input order.
   * @throws {@link PreviewOrgExpiredError} when no live preview org exists for
   * the current source org (including when the source connection has no orgId
   * to key on).
   * @throws {@link PreviewOrgTemporarilyUnavailableError} (bubbled from the
   * reuse probe) when the preview service is transiently unavailable.
   */
  async writeToPreviewOrg(groups: Record<string, SObjectInput[]>): Promise<PreviewOrgWriteResponse> {
    const objectTypes = Object.keys(groups);
    // Validate every SObject name up front (fail before any DML). Names are
    // interpolated into a SOQL query on the read path, so restrict to the SObject
    // API-name character set — this also closes the interpolation as an
    // injection vector.
    for (const objectType of objectTypes) {
      if (!isValidSObjectName(objectType)) {
        throw new Error(`Invalid SObject API name for preview-org write: '${objectType}'`);
      }
    }

    // Self-gate via the reuse probe (never creates). A missing/expired org
    // throws PreviewOrgExpiredError.
    const { connection, record } = await this.resolveLiveOrg();

    // Write parents-before-children (forward order); return results per type.
    const records: Record<string, PreviewOrgWriteResult[]> = {};
    for (const objectType of objectTypes) {
      records[objectType] = await this.writeBatchWithRetry(connection, objectType, groups[objectType]);
    }
    return { orgId: record.orgId, records };
  }

  /**
   * Resolve the current live preview org's handle via the reuse probe, throwing
   * {@link PreviewOrgExpiredError} when none is live. The single self-gate for
   * the read/write entrypoints; NEVER creates an org.
   */
  private async resolveLiveOrg(): Promise<PreviewOrgHandle> {
    const { handle } = await this.getExistingPreviewOrg();
    if (!handle) {
      throw new PreviewOrgExpiredError(
        'No live preview org exists for the current source org; run a preview to create one first'
      );
    }
    return handle;
  }

  /**
   * Write one object type's records, then re-attempt (once) any that failed.
   *
   * Each record picks its own operation from whether it carries an `Id`: records
   * with an `Id` upsert (update in place, keyed on `Id`), records without one
   * insert. The two partitions are written independently, then their per-record
   * outcomes are stitched back into the caller's original input order. Any index
   * that failed the first pass is re-written in a second call (same operation)
   * and its slot overwritten with the second outcome, flagged `retried: true`,
   * whether it ultimately succeeded or not. A whole-call throw (e.g. a network
   * blip) is folded into per-record failures so one bad batch never rejects the
   * surrounding call.
   */
  private async writeBatchWithRetry(
    connection: Connection,
    objectType: string,
    records: SObjectInput[]
  ): Promise<PreviewOrgWriteResult[]> {
    if (records.length === 0) {
      return [];
    }

    // Partition by Id presence, remembering each record's original index so the
    // two operations' outcomes can be stitched back into input order.
    const inserts: Array<{ index: number; record: SObjectInput }> = [];
    const upserts: Array<{ index: number; record: SObjectInput }> = [];
    records.forEach((record, index) => {
      (hasId(record) ? upserts : inserts).push({ index, record });
    });

    const results = new Array<PreviewOrgWriteResult>(records.length);
    await Promise.all([
      this.writePartitionWithRetry(connection, objectType, inserts, 'insert', results),
      this.writePartitionWithRetry(connection, objectType, upserts, 'upsert', results)
    ]);
    return results;
  }

  /**
   * Write one partition (all-insert or all-upsert) of an object type's records
   * with a single retry pass, placing each outcome into `results` at the
   * record's original index (so a mixed insert/upsert batch reassembles in input
   * order). No-ops for an empty partition.
   */
  private async writePartitionWithRetry(
    connection: Connection,
    objectType: string,
    entries: Array<{ index: number; record: SObjectInput }>,
    operation: WriteOperation,
    results: PreviewOrgWriteResult[]
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    const records = entries.map(e => e.record);
    const written = await this.writeRecords(connection, objectType, records, operation);
    entries.forEach((entry, pos) => {
      results[entry.index] = written[pos];
    });

    // Collect the entries that failed the first attempt for a single retry pass.
    const retryEntries = entries.filter((_, pos) => !written[pos].success);
    if (retryEntries.length === 0) {
      return;
    }

    this.logger.info('Retrying failed writes once', { objectType, operation, retryCount: retryEntries.length });
    const retryResults = await this.writeRecords(
      connection,
      objectType,
      retryEntries.map(e => e.record),
      operation
    );
    retryEntries.forEach((entry, retryPos) => {
      results[entry.index] = { ...retryResults[retryPos], retried: true };
    });
  }

  /**
   * Write one object type's records via the given operation, chunking into
   * ≤{@link MAX_RECORDS_PER_CALL}-record calls (the platform's per-call ceiling)
   * and concatenating outcomes in input order. Maps jsforce `SaveResult`s to
   * {@link PreviewOrgWriteResult}s.
   *
   * A thrown call (auth/transport) degrades to a uniform failure per record so
   * the retry/bulk layers stay total. Degradation is scoped to the chunk that
   * threw: one bad chunk fails only its own records, and the surrounding chunks'
   * real outcomes are preserved — a transient blip on chunk 3 doesn't discard
   * chunks 1–2's successes.
   */
  private async writeRecords(
    connection: Connection,
    objectType: string,
    records: SObjectInput[],
    operation: WriteOperation
  ): Promise<PreviewOrgWriteResult[]> {
    const results: PreviewOrgWriteResult[] = [];
    for (let start = 0; start < records.length; start += MAX_RECORDS_PER_CALL) {
      const chunk = records.slice(start, start + MAX_RECORDS_PER_CALL);
      results.push(...(await this.writeChunk(connection, objectType, chunk, operation)));
    }
    return results;
  }

  /**
   * Single DML call for one object-type chunk (≤{@link MAX_RECORDS_PER_CALL}
   * records): `create` for insert, `upsert` keyed on `Id` for upsert. Maps
   * jsforce `SaveResult`s to {@link PreviewOrgWriteResult}s; a thrown call
   * degrades to a uniform failure per record in the chunk.
   */
  private async writeChunk(
    connection: Connection,
    objectType: string,
    records: SObjectInput[],
    operation: WriteOperation
  ): Promise<PreviewOrgWriteResult[]> {
    try {
      // Passing an array yields SaveResult[] in input order; normalize the
      // single-element case (jsforce may hand back a lone object) to an array.
      const sobject = connection.sobject(objectType);
      const raw =
        operation === 'upsert'
          ? await sobject.upsert(records as never, 'Id' as never)
          : await sobject.create(records as never);
      const saveResults = Array.isArray(raw) ? raw : [raw];
      return saveResults.map(toWriteResult);
    } catch (error) {
      // Library/transport error messages are out of our control and may embed a
      // token or instance credential; scrub before handing them back to the
      // caller, matching the read path (see getExistingPreviewOrg).
      const message = scrubSecrets(error instanceof Error ? error.message : String(error));
      const failure: PreviewOrgWriteError = { message };
      return records.map(() => ({ success: false, errors: [failure] }));
    }
  }

  /**
   * Whether a reusable preview org already exists for the current source org +
   * project, judged by the persisted record alone — no network round-trip.
   *
   * This is the cheap reuse pre-filter from {@link getOrCreatePreviewOrg} (matching
   * source org + project, not clock-expired) WITHOUT the authoritative Tooling
   * liveness probe (`fetchFreshCredentials` + `isTokenLive`). It exists so a caller
   * can decide up front whether to offer "open an existing org" vs "create one"
   * without paying for an HTTP round-trip on a UI-blocking path.
   *
   * The tradeoff is a rare, self-healing false positive: a record that is fresh by
   * the clock but whose token was rotated server-side reads as valid here, yet the
   * real open path (`getOrCreatePreviewOrg`) runs the full liveness check and
   * transparently recreates the org. The authoritative check therefore stays where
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
          isPermsetAssignmentDone: false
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
    const matching = records.filter(r => r.sourceOrgId === sourceOrgId && this.matchesProject(r));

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
        this.logger.warn(`Failed to delete preview org ${record.username}: ${scrubSecrets(error.message)}`);
      }
    }

    this.logger.info(`Deleted ${matching.length} preview org(s)`);
  }
}

/**
 * Whether a string is a syntactically valid SObject API name — letters, digits,
 * and underscores only (covers standard names like `Account` and custom ones
 * like `My_Object__c`). Used to guard the SObject names interpolated into the
 * `SELECT Id FROM <name>` existence query, so rejecting anything else keeps that
 * interpolation from being an injection vector.
 */
const isValidSObjectName = (name: string): boolean => /^[A-Za-z0-9_]+$/.test(name);

/**
 * Whether a record carries a non-empty `Id`, which decides its write operation:
 * a record with an `Id` is upserted (updated in place), one without is inserted.
 * Guards against a blank/whitespace `Id` that would upsert against nothing.
 */
const hasId = (record: SObjectInput): boolean => typeof record.Id === 'string' && record.Id.trim().length > 0;

/**
 * Map a jsforce `SaveResult` to the public {@link PreviewOrgWriteResult}, so the
 * host/agent-facing API stays decoupled from jsforce's DML types. jsforce names
 * its per-error code `errorCode`; the public type exposes it as `statusCode`.
 */
const toWriteResult = (raw: {
  success: boolean;
  id?: string;
  errors?: Array<{ errorCode?: string; statusCode?: string; message: string; fields?: string[] }>;
}): PreviewOrgWriteResult => {
  if (raw.success && raw.id) {
    return { success: true, id: raw.id };
  }
  return {
    success: false,
    errors: (raw.errors ?? []).map(e => ({
      statusCode: e.errorCode ?? e.statusCode,
      message: e.message,
      fields: e.fields
    }))
  };
};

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
    throw new Error(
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
 * Liveness probe for a preview-org Connection. Preview JWTs have no refresh
 * token, so `refreshAuth()` is just an "is the token still accepted?" check:
 * it resolves for a live token and throws for an expired one. Guards the window
 * where the org is still alive but its once-minted token has hit its TTL.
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
 * Re-read the `PreviewOrgInfo` Tooling record (via the source connection) to get
 * a live JWT for the preview org. The record carries no token, so a live token
 * from `retrieve(recordId)` is the only credential source.
 *
 * - `CREATED` + non-null `AccessToken` → fresh credentials.
 * - `EXPIRED` / HTTP 404 → {@link PreviewOrgExpiredError} (caller deletes the
 *   stale record and recreates).
 * - `FAILED` + `TEMPORARILY_UNAVAILABLE` → {@link PreviewOrgTemporarilyUnavailableError}
 *   (caller must NOT recreate).
 * - No live token returned → {@link PreviewOrgExpiredError}. There is no cached
 *   fallback: without a usable token the record is unreusable, so the caller
 *   deletes it and creates a fresh preview org.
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
    // A terminal FAILED means the org is unusable — treat it as expired (delete +
    // recreate) rather than handing back a Connection built on a dead org.
    throw new PreviewOrgExpiredError('Preview org is no longer available', {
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

  // No live token and no cached fallback — the record is unreusable, so treat it
  // as expired and let the caller delete it and recreate the org.
  throw new PreviewOrgExpiredError('Preview org did not return a usable token', {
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
