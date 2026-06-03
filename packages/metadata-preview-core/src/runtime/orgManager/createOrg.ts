import { Connection, PollingClient, StatusResult } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { ILogger } from '../../sdk/logger';
import { IPreviewStorage, PreviewOrgRecord } from '../../sdk/previewStorage';
import { isSalesforceError } from '../../sdk/salesforceError';
import {
  PreviewOrgIneligibleError,
  PreviewOrgTemporarilyUnavailableError,
  PreviewOrgCreationFailedError,
  PREVIEW_TEMPORARILY_UNAVAILABLE_CODE,
  PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE
} from '../../sdk/previewOrgErrors';
import { convertTo15CharId, convertTo18CharId } from '../utils/utils';

type PreviewOrgInfoRecord = {
  Id: string;
  PreviewOrg: string;
  SourceOrg: string;
  User: string;
  Username: string | null;
  LoginUrl: string | null;
  Status: 'IN_PROGRESS' | 'CREATED' | 'FAILED' | 'EXPIRED';
  AccessToken: string | null;
  ExpirationDate: string | null;
  ErrorCode: string | null;
  ErrorMessage: string | null;
};

/**
 * Create a new preview org by invoking the Tooling API and persisting the
 * result through the supplied {@link IPreviewStorage}.
 *
 * Phase 4c: this function consumes a `Connection` (not an `Org`) to read source
 * details, and writes credentials + per-org pipeline state through `storage`.
 * No `AuthInfo.create({...}).save()` and no `PreviewOrgConfig` calls remain in
 * the runtime — those primitives now live behind the host's
 * `VSCodePreviewStorage` (or similar) implementation.
 */
export const createOrg = async (
  sourceConnection: Connection,
  storage: IPreviewStorage,
  rootLogger: ILogger
): Promise<PreviewOrgRecord> => {
  const logger = rootLogger.child('CreateOrg');
  logger.info('Creating new preview org');

  // Step 1: Resolve the source org/user from the connection's identity.
  //
  // `identity()` returns the server-validated (organization_id, user_id) pair
  // for the access token — i.e. the org the request is actually authenticated to.
  const identity = await sourceConnection.identity();
  const sourceOrgId = identity.organization_id;
  const userId = identity.user_id;

  if (!sourceOrgId || !userId) {
    throw new Error('Source connection identity is missing organization_id or user_id');
  }

  // Local grouping key for storage + reuse matching. OrgManager filters cached
  // preview-org records by `getAuthInfoFields().orgId` (a network-free read), so
  // we persist that same value as the record's sourceOrgId to keep the reuse
  // path consistent. It normally equals `identity.organization_id`; if the
  // cached auth is stale it may differ, but as an internal grouping key that is
  // harmless — the store and the filter both use the same cached value.
  const storedSourceOrgId = sourceConnection.getAuthInfoFields().orgId ?? sourceOrgId;

  logger.debug('Source org details', { sourceOrgId, storedSourceOrgId, userId });

  // Step 2: Create PreviewOrgInfo record.
  //
  // A rejected `create()` (HTTP 400 eligibility/precondition failure, or
  // today's `FIELD_INTEGRITY_EXCEPTION`) surfaces as a jsforce `HttpApiError`,
  // which `isSalesforceError` already matches. We translate it into a typed,
  // non-retryable `PreviewOrgIneligibleError` carrying the server message
  // verbatim — we NEVER `JSON.stringify` the raw error (that produced the
  // cryptic dump the user saw).
  logger.info('Creating PreviewOrgInfo record');
  // The PreviewOrgInfo API requires the 15-character form for both SourceOrg and
  // User. The 18-character form is rejected with a misleading
  // FIELD_INTEGRITY_EXCEPTION: "Cannot create a preview org for a different
  // organization or user". `identity()` returns 18-char IDs, so convert both.
  const sourceOrg15 = convertTo15CharId(sourceOrgId);
  const user15 = convertTo15CharId(userId);
  let createResult;
  try {
    createResult = await sourceConnection.tooling.sobject('PreviewOrgInfo').create({
      SourceOrg: sourceOrg15,
      User: user15
    });
  } catch (error) {
    if (isSalesforceError(error)) {
      const sfError = error as Error & {
        errorCode?: string;
        fields?: string[];
        data?: { message?: string; fields?: string[] };
      };
      throw new PreviewOrgIneligibleError(
        sfError.message ?? sfError.data?.message ?? 'Preview org creation was rejected',
        {
          errorCode: sfError.errorCode,
          fields: sfError.fields ?? sfError.data?.fields,
          cause: error
        }
      );
    }
    throw error;
  }

  if (!createResult.success || !createResult.id) {
    throw new Error(`Failed to create PreviewOrgInfo: ${JSON.stringify(createResult.errors)}`);
  }

  const recordId = createResult.id;
  logger.debug('PreviewOrgInfo record created', { recordId });

  // Step 3: Poll for completion
  logger.info('Polling for preview org creation to complete');
  const pollingOptions: PollingClient.Options = {
    async poll(): Promise<StatusResult> {
      const record = await sourceConnection.tooling.sobject('PreviewOrgInfo').retrieve(recordId);

      logger.debug('Polling status', { status: record.Status, recordId });

      const status = (record as any).Status as string;

      if (status === 'CREATED') {
        return { completed: true, payload: record };
      }

      if (status === 'FAILED') {
        // Read the structured failure fields off the record. Retry is keyed
        // strictly off `ErrorCode === TEMPORARILY_UNAVAILABLE`, never off the
        // (drift-prone) message wording. Everything else fails fast; the legacy
        // fallback string is preserved for FAILED-without-code.
        const errorCode = (record as any).ErrorCode as string | null;
        const errorMessage = (record as any).ErrorMessage as string | null;

        if (errorCode === PREVIEW_TEMPORARILY_UNAVAILABLE_CODE) {
          throw new PreviewOrgTemporarilyUnavailableError(errorMessage ?? PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE, {
            errorCode
          });
        }

        throw new PreviewOrgCreationFailedError(errorMessage ?? 'Preview org creation failed', {
          errorCode: errorCode ?? undefined
        });
      }

      if (status === 'EXPIRED') {
        throw new PreviewOrgCreationFailedError('Preview org creation expired', { errorCode: 'EXPIRED' });
      }

      return { completed: false };
    },
    frequency: Duration.seconds(2),
    timeout: Duration.minutes(3)
  };

  const pollingClient = await PollingClient.create(pollingOptions);
  const pollResult = await pollingClient.subscribe();
  const previewOrgInfo = pollResult as PreviewOrgInfoRecord;

  logger.info('Preview org created successfully', {
    previewOrgId: previewOrgInfo.PreviewOrg,
    username: previewOrgInfo.Username
  });

  // Step 4: Validate required fields
  if (!previewOrgInfo.Username || !previewOrgInfo.AccessToken || !previewOrgInfo.LoginUrl) {
    throw new Error('Preview org creation completed but missing required auth fields');
  }

  // Step 5: Build the PreviewOrgRecord and hand it to storage. The storage
  // implementation is responsible for persisting the credentials securely
  // (e.g. via `AuthInfo` for VS Code) AND persisting the per-org metadata.
  const orgId18 = convertTo18CharId(previewOrgInfo.PreviewOrg);
  const record: PreviewOrgRecord = {
    orgId: orgId18,
    // The PreviewOrgInfo record id (from `create()`), persisted so the reuse
    // path can re-fetch a fresh JWT via `retrieve(recordId)` (refresh-on-fetch).
    recordId,
    username: previewOrgInfo.Username,
    accessToken: previewOrgInfo.AccessToken,
    instanceUrl: previewOrgInfo.LoginUrl,
    loginUrl: previewOrgInfo.LoginUrl,
    userId: previewOrgInfo.User,
    sourceOrgId: storedSourceOrgId,
    createdAt: new Date().toISOString(),
    expiresAt: previewOrgInfo.ExpirationDate ?? undefined
  };

  // The Tooling API has already provisioned the preview org by this point. If
  // local persistence fails (disk full, Redis down, VS Code AuthInfo write
  // error), the org will exist in Salesforce but no local record will point
  // to it — the next reuse pass won't find it and the user will create
  // another preview org. Surface the leak loudly so the user can clean up
  // manually instead of silently swallowing the failure.
  try {
    await storage.save(record);
  } catch (error) {
    logger.error(
      `Preview org ${previewOrgInfo.PreviewOrg} created in Salesforce but could not be persisted locally — manual cleanup may be required.`,
      error
    );
    const wrapped = new Error(
      `Preview org ${previewOrgInfo.PreviewOrg} was created but failed to save locally: ${
        error instanceof Error ? error.message : String(error)
      }. Manual cleanup may be required.`
    );
    if (error instanceof Error) {
      // Set `cause` as a property; the ES2022 `Error` constructor option isn't
      // available under the package's es2020 target.
      (wrapped as Error & { cause?: unknown }).cause = error;
    }
    throw wrapped;
  }

  logger.info('Preview org setup complete', { username: previewOrgInfo.Username });
  return record;
};
