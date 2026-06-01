import { Connection, PollingClient, StatusResult } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { ILogger } from '../../sdk/logger';
import { IPreviewStorage, PreviewOrgRecord } from '../../sdk/previewStorage';
import { convertTo18CharId } from '../utils/utils';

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

  // Step 1: Get source org details via the connection
  const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
  if (!sourceOrgId) {
    throw new Error('Source connection is missing orgId');
  }
  const identity = await sourceConnection.identity();
  const userId = identity.user_id;

  if (!userId) {
    throw new Error('User ID not found in current org');
  }

  logger.debug('Source org details', { sourceOrgId, userId });

  // Step 2: Create PreviewOrgInfo record
  logger.info('Creating PreviewOrgInfo record');
  const createResult = await sourceConnection.tooling.sobject('PreviewOrgInfo').create({
    SourceOrg: sourceOrgId,
    User: userId
  });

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
        throw new Error('Preview org creation failed');
      }

      if (status === 'EXPIRED') {
        throw new Error('Preview org creation expired');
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
    username: previewOrgInfo.Username,
    accessToken: previewOrgInfo.AccessToken,
    instanceUrl: previewOrgInfo.LoginUrl,
    loginUrl: previewOrgInfo.LoginUrl,
    userId: previewOrgInfo.User,
    sourceOrgId,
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
