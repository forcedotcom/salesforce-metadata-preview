import { Org, AuthInfo, PollingClient, StatusResult } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { Logger } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrgConfig } from '../config/previewOrgConfig';

const logger = new Logger('CreateOrg');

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
 * Create a new preview org
 */
export const createOrg = async (currentOrg: Org): Promise<Org> => {
  logger.info('Creating new preview org');

  // Step 1: Get source org details
  const sourceOrgId = currentOrg.getOrgId();
  const connection = currentOrg.getConnection();
  const identity = await connection.identity();
  const userId = identity.user_id;

  if (!userId) {
    throw new Error('User ID not found in current org');
  }

  logger.debug('Source org details', { sourceOrgId, userId });

  // Step 2: Create PreviewOrgInfo record
  logger.info('Creating PreviewOrgInfo record');
  const createResult = await connection.tooling.sobject('PreviewOrgInfo').create({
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
      const record = await connection.tooling.sobject('PreviewOrgInfo').retrieve(recordId);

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

  // Step 5: Create and save AuthInfo
  logger.debug('Creating AuthInfo for preview org');

  // TODO: should this be present by default?
  let loginUrl = previewOrgInfo.LoginUrl;
  if (!loginUrl.startsWith('https://')) {
    loginUrl = `https://${loginUrl}`;
  }
  // if (!loginUrl.endsWith(':6101')) {
  //   loginUrl = `${loginUrl}:6101`;
  // }

  const authInfo = await AuthInfo.create({
    username: previewOrgInfo.Username,
    accessTokenOptions: {
      accessToken: previewOrgInfo.AccessToken,
      instanceUrl: loginUrl
    }
  });
  await authInfo.save();

  // Step 6: Save preview org metadata
  logger.debug('Saving preview org metadata');
  const orgId18 = convertTo18CharId(previewOrgInfo.PreviewOrg);
  const previewOrgConfig = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId18));
  previewOrgConfig.set('orgId', orgId18);
  previewOrgConfig.set('username', previewOrgInfo.Username);
  previewOrgConfig.set('loginUrl', loginUrl);
  previewOrgConfig.set('userId', previewOrgInfo.User);
  previewOrgConfig.set('sourceOrgId', sourceOrgId);
  previewOrgConfig.set('createdAt', new Date().toISOString());
  if (previewOrgInfo.ExpirationDate) {
    previewOrgConfig.set('expiresAt', previewOrgInfo.ExpirationDate);
  }
  await previewOrgConfig.write();

  // Step 7: Create and return Org instance
  logger.info('Preview org setup complete', { username: previewOrgInfo.Username });
  return await Org.create({ aliasOrUsername: previewOrgInfo.Username });
};

/**
 * Converts a 15-character Salesforce ID to its 18-character equivalent.
 * The 18-character version includes a 3-character checksum suffix for case-insensitive uniqueness.
 *
 * @param id - Salesforce ID (15 or 18 characters)
 * @returns 18-character Salesforce ID
 * @throws Error if ID is not 15 or 18 characters
 */
const convertTo18CharId = (id: string): string => {
  if (id.length === 18) {
    return id;
  }

  if (id.length !== 15) {
    throw new Error(`Invalid Salesforce ID length: ${id.length}. Expected 15 or 18 characters.`);
  }

  const CHECKSUM_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
  let suffix = '';

  // Process ID in 3 chunks of 5 characters
  for (let i = 0; i < 3; i++) {
    let bitmask = 0;

    // Check each character in the chunk
    for (let j = 0; j < 5; j++) {
      const char = id.charAt(i * 5 + j);
      // Set bit if character is uppercase letter
      if (char >= 'A' && char <= 'Z') {
        bitmask += 1 << j;
      }
    }

    // Convert bitmask to checksum character
    suffix += CHECKSUM_CHARS.charAt(bitmask);
  }

  return id + suffix;
};
