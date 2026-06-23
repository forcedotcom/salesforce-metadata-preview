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
import { PREVIEW_ORG_POLL_TIMEOUT_MS, PREVIEW_ORG_POLL_FREQUENCY_MS } from './previewOrgPollConfig';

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
 * Create a new preview org via the Tooling API and persist the result through
 * the supplied {@link IPreviewStorage}. Reads source details from the given
 * `Connection`; pipeline-state persistence is the host's concern.
 *
 * The freshly-minted access token is returned separately (never persisted) so
 * the caller can build the first connection in memory; the saved record carries
 * no credentials.
 */
export const createOrg = async (
  sourceConnection: Connection,
  storage: IPreviewStorage,
  rootLogger: ILogger,
  projectId?: string
): Promise<{ record: PreviewOrgRecord; accessToken: string }> => {
  const logger = rootLogger.child('CreateOrg');
  logger.info('Creating new preview org');

  // `identity()` returns the server-validated (organization_id, user_id) the
  // access token is authenticated to.
  const identity = await sourceConnection.identity();
  const sourceOrgId = identity.organization_id;
  const userId = identity.user_id;

  if (!sourceOrgId || !userId) {
    throw new Error('Source connection identity is missing organization_id or user_id');
  }

  // Grouping key for storage + reuse matching. OrgManager filters records by
  // `getAuthInfoFields().orgId` (a network-free read), so persist that same
  // value; both sides use the same cached id, so a stale value stays consistent.
  const storedSourceOrgId = sourceConnection.getAuthInfoFields().orgId ?? sourceOrgId;

  logger.debug('Source org details', { sourceOrgId, storedSourceOrgId, userId });

  // The PreviewOrgInfo API requires the 15-character ID form for both SourceOrg
  // and User; the 18-char form is rejected with a misleading
  // FIELD_INTEGRITY_EXCEPTION. `identity()` returns 18-char IDs, so convert both.
  logger.info('Creating PreviewOrgInfo record');
  const sourceOrg15 = convertTo15CharId(sourceOrgId);
  const user15 = convertTo15CharId(userId);
  let createResult;
  try {
    createResult = await sourceConnection.tooling.sobject('PreviewOrgInfo').create({
      SourceOrg: sourceOrg15,
      User: user15
    });
  } catch (error) {
    // A rejected create (eligibility/precondition failure) arrives as a jsforce
    // error; surface it as a typed, non-retryable error with the server message
    // intact rather than a stringified dump.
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

  logger.info('Polling for preview org creation to complete');
  const pollingOptions: PollingClient.Options = {
    async poll(): Promise<StatusResult> {
      let record: PreviewOrgInfoRecord;
      try {
        record = (await sourceConnection.tooling
          .sobject('PreviewOrgInfo')
          .retrieve(recordId)) as unknown as PreviewOrgInfoRecord;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/ETIMEDOUT|ENOTFOUND|ECONNRESET|socket hang up/.test(msg)) {
          logger.debug('Transient network error while polling; continuing', { recordId });
          return { completed: false };
        }
        throw err;
      }

      logger.debug('Polling status', { status: record.Status, recordId });

      if (record.Status === 'CREATED') {
        // CREATED can arrive before the token is minted, so completion also
        // requires usable credentials. While they're missing we return
        // {completed:false} rather than throwing: PollingClient prefers a thrown
        // poll() error over its own timeout, so throwing here would mask the
        // named PreviewOrgCreatePollTimeout that the deadline is meant to raise.
        const hasUsableCredentials = !!(record.AccessToken && record.Username && record.LoginUrl);
        // Log only whether the token is present, never its value.
        logger.debug('Polling CREATED status', { recordId, hasToken: hasUsableCredentials });
        if (hasUsableCredentials) {
          return { completed: true, payload: record };
        }
        return { completed: false };
      }

      if (record.Status === 'FAILED') {
        // Retry is keyed strictly off ErrorCode === TEMPORARILY_UNAVAILABLE,
        // never off the drift-prone message; everything else fails fast.
        if (record.ErrorCode === PREVIEW_TEMPORARILY_UNAVAILABLE_CODE) {
          throw new PreviewOrgTemporarilyUnavailableError(
            record.ErrorMessage ?? PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE,
            { errorCode: record.ErrorCode }
          );
        }

        throw new PreviewOrgCreationFailedError(record.ErrorMessage ?? 'Preview org creation failed', {
          errorCode: record.ErrorCode ?? undefined
        });
      }

      if (record.Status === 'EXPIRED') {
        throw new PreviewOrgCreationFailedError('Preview org creation expired', { errorCode: 'EXPIRED' });
      }

      return { completed: false };
    },
    frequency: Duration.milliseconds(PREVIEW_ORG_POLL_FREQUENCY_MS),
    timeout: Duration.milliseconds(PREVIEW_ORG_POLL_TIMEOUT_MS),
    // On timeout PollingClient throws an SfError with this name. It is not a
    // PreviewOrgError, so isRetryablePreviewOrgError is false: the timeout is
    // terminal and distinct from a creation failure, with no recreate within
    // the same attempt.
    timeoutErrorName: 'PreviewOrgCreatePollTimeout'
  };

  const pollingClient = await PollingClient.create(pollingOptions);
  const pollResult = await pollingClient.subscribe();
  const previewOrgInfo = pollResult as PreviewOrgInfoRecord;

  logger.info('Preview org created successfully', {
    previewOrgId: previewOrgInfo.PreviewOrg,
    username: previewOrgInfo.Username
  });

  if (!previewOrgInfo.Username || !previewOrgInfo.AccessToken || !previewOrgInfo.LoginUrl) {
    throw new Error('Preview org creation completed but missing required auth fields');
  }

  const orgId18 = convertTo18CharId(previewOrgInfo.PreviewOrg);
  const record: PreviewOrgRecord = {
    orgId: orgId18,
    // Persisted so the reuse path can re-fetch a fresh JWT via retrieve(recordId).
    recordId,
    username: previewOrgInfo.Username,
    instanceUrl: previewOrgInfo.LoginUrl,
    loginUrl: previewOrgInfo.LoginUrl,
    userId: previewOrgInfo.User,
    sourceOrgId: storedSourceOrgId,
    projectId,
    createdAt: new Date().toISOString(),
    expiresAt: previewOrgInfo.ExpirationDate ?? undefined
  };

  // The org already exists in Salesforce by now. If persistence fails, no local
  // record points to it and the next reuse pass won't find it — surface the leak
  // loudly so it can be cleaned up rather than swallowed.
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
      (wrapped as Error & { cause?: unknown }).cause = error;
    }
    throw wrapped;
  }

  logger.info('Preview org setup complete', { username: previewOrgInfo.Username });
  return { record, accessToken: previewOrgInfo.AccessToken };
};
