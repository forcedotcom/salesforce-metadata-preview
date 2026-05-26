import { Connection, PollingClient, StatusResult } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { ILogger, IPreviewOrgStore } from '../../sdk';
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
 * Creates a PreviewOrgInfo record, polls until it is ready, persists metadata,
 * and returns the org ID and record ID.
 *
 * Credential handling (AuthInfo, Connection, Org) is intentionally absent here —
 * callers obtain a live Org via IPreviewOrgLoader.load() using the returned recordId.
 */
export const createOrg = async (
  sourceConnection: Connection,
  logger: ILogger,
  previewOrgStore: IPreviewOrgStore,
  pollingTimeoutMinutes: number = 3
): Promise<{ orgId: string; recordId: string }> => {
  if (pollingTimeoutMinutes <= 0 || pollingTimeoutMinutes > 30) {
    throw new Error(`Invalid polling timeout: ${pollingTimeoutMinutes} minutes. Must be between 1 and 30 minutes.`);
  }

  logger.info('Creating new preview org');

  const identity = await sourceConnection.identity();
  const userId = identity.user_id;
  const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;

  if (!userId) {
    throw new Error('User ID not found in current org');
  }

  if (!sourceOrgId) {
    throw new Error('Org ID not found in source connection');
  }

  let createResult;
  try {
    createResult = await sourceConnection.tooling.sobject('PreviewOrgInfo').create({
      SourceOrg: sourceOrgId,
      User: userId
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('Failed to create PreviewOrgInfo record', error instanceof Error ? error : undefined);
    throw new Error(`Failed to create PreviewOrgInfo record: ${errorMessage}`);
  }

  if (!createResult.success || !createResult.id) {
    const errors = JSON.stringify(createResult.errors);
    logger.error('PreviewOrgInfo creation failed');
    throw new Error(`Failed to create PreviewOrgInfo: ${errors}`);
  }

  const recordId = createResult.id;

  const pollingOptions: PollingClient.Options = {
    async poll(): Promise<StatusResult> {
      const record = await sourceConnection.tooling.sobject('PreviewOrgInfo').retrieve(recordId);
      const status = (record as PreviewOrgInfoRecord).Status;

      if (status === 'CREATED') {
        return { completed: true, payload: record };
      }

      if (status === 'FAILED') {
        logger.error('Preview org creation failed');
        throw new Error('Preview org creation failed');
      }

      if (status === 'EXPIRED') {
        logger.error('Preview org creation expired');
        throw new Error('Preview org creation expired');
      }

      return { completed: false };
    },
    frequency: Duration.seconds(2),
    timeout: Duration.minutes(pollingTimeoutMinutes)
  };

  let pollResult;
  try {
    const pollingClient = await PollingClient.create(pollingOptions);
    pollResult = await pollingClient.subscribe();
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('Polling failed', error instanceof Error ? error : undefined);
    throw new Error(`Preview org polling failed: ${errorMessage}`);
  }

  const previewOrgInfo = pollResult as PreviewOrgInfoRecord;

  logger.info('Preview org created successfully', { username: previewOrgInfo.Username });

  if (!previewOrgInfo.Username || !previewOrgInfo.AccessToken || !previewOrgInfo.LoginUrl) {
    throw new Error('Preview org creation completed but missing required auth fields');
  }

  const orgId18 = convertTo18CharId(previewOrgInfo.PreviewOrg);

  await previewOrgStore.save(orgId18, {
    orgId: orgId18,
    recordId,
    username: previewOrgInfo.Username,
    loginUrl: previewOrgInfo.LoginUrl,
    userId: previewOrgInfo.User,
    sourceOrgId,
    createdAt: new Date().toISOString()
  });

  return { orgId: orgId18, recordId };
};
