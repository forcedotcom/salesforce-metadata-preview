import {
  Org,
  AuthInfo,
  Connection,
  AuthFields,
  StateAggregator,
  AuthRemover,
  ConfigAggregator
} from '@salesforce/core';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrgConfig } from '../config/previewOrgConfig';
import { createOrg } from './createOrg';

const logger = new Logger('OrgManager');

interface PreviewAuthFields extends AuthFields {
  isPreview?: boolean;
}

/**
 * Manages a single preview org instance throughout its lifecycle
 */
export class OrgManager {
  private readonly uiService: UIService;

  constructor(uiService: UIService) {
    this.uiService = uiService;
  }

  /**
   * Get the current org or create a new preview org if none exists
   */
  async getOrCreatePreviewOrg(): Promise<Org | undefined> {
    // Find preview org
    const previewOrg = await this.getCurrentPreviewOrg();

    if (previewOrg && (await isAccessTokenValid(previewOrg))) {
      logger.info('Returning existing preview org', { username: previewOrg.getUsername() });
      return previewOrg;
    }

    logger.info('Creating a new preview org');
    return await this.uiService.withProgress('Creating a new preview org...', async () => {
      const currentOrg = await Org.create();
      const previewOrg = await createOrg(currentOrg);

      const stateAgg = await StateAggregator.getInstance();
      const username = previewOrg.getUsername();

      stateAgg.orgs.update(username!, {
        isPreview: true
      } as PreviewAuthFields);

      await stateAgg.orgs.write(username!);
      return previewOrg;
    });
  }

  /**
   * Delete the current org instance
   */
  async deleteCurrentPreviewOrg(): Promise<void> {
    // Find preview org
    const previewOrg = await this.getCurrentPreviewOrg();

    if (previewOrg) {
      await deletePreviewOrg(previewOrg);
    } else {
      logger.debug('No org to delete');
    }
  }

  /**
   * Delete all preview orgs
   */
  async deleteAllPreviewOrgs(): Promise<void> {
    logger.info('Deleting all preview orgs');

    const stateAgg = await StateAggregator.getInstance();
    const allOrgs = await stateAgg.orgs.readAll(true);

    // Find all preview orgs
    const previewOrgs = allOrgs.filter(org => (org as PreviewAuthFields).isPreview === true);

    if (previewOrgs.length === 0) {
      logger.info('No preview orgs to delete');
      return;
    }

    logger.info(`Found ${previewOrgs.length} preview org(s) to delete`);

    // Delete each preview org
    for (const previewOrgAuth of previewOrgs) {
      if (previewOrgAuth && previewOrgAuth.username) {
        try {
          const previewOrg = await Org.create({ aliasOrUsername: previewOrgAuth.username });
          await deletePreviewOrg(previewOrg);
        } catch (err) {
          const error = err as Error;
          logger.warn(`Failed to delete preview org ${previewOrgAuth.username}: ${error.message}`);
        }
      }
    }

    logger.info(`Deleted ${previewOrgs.length} preview org(s)`);
  }

  /**
   * Mark the current preview org as dirty (needs redeployment)
   */
  async markPreviewOrgDirty(): Promise<void> {
    const previewOrg = await this.getCurrentPreviewOrg();

    if (!previewOrg) {
      logger.debug('No preview org to mark as dirty');
      return;
    }

    try {
      const orgId = previewOrg.getOrgId();
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

      if (await config.exists()) {
        config.set('isDeploymentDone', false);
        await config.write();
        logger.info('Marked preview org as dirty', { username: previewOrg.getUsername() });
      } else {
        logger.debug('Preview org config does not exist, nothing to mark as dirty');
      }
    } catch (err) {
      const error = err as Error;
      logger.warn(`Failed to mark preview org as dirty: ${error.message}`);
    }
  }

  /**
   * Get the current org if one exists
   */
  async getCurrentPreviewOrg(): Promise<Org | undefined> {
    // Clear the cache to force reading from disk
    await ConfigAggregator.clearInstance();

    const stateAgg = await StateAggregator.getInstance();
    const allOrgs = await stateAgg.orgs.readAll(true);

    // Get current default org ID
    const currentOrg = await Org.create();
    const currentOrgId = currentOrg.getOrgId();

    // Find all preview orgs
    const previewOrgs = allOrgs.filter(org => (org as PreviewAuthFields).isPreview === true);

    // Check each preview org to find one that matches the current source org
    for (const previewOrg of previewOrgs) {
      if (previewOrg && previewOrg.username) {
        logger.debug('Checking preview org', { username: previewOrg.username });

        // Load the preview org to get its org ID
        const previewOrgInstance = await Org.create({ aliasOrUsername: previewOrg.username });
        const previewOrgId = previewOrgInstance.getOrgId();

        // Load the preview org config to check source org ID
        const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(previewOrgId));

        if (await config.exists()) {
          const sourceOrgId = config.get('sourceOrgId');
          const expiresAt = config.get('expiresAt');

          // Check if the preview org has expired
          if (expiresAt) {
            const expirationDate = new Date(expiresAt);
            const now = new Date();

            if (expirationDate < now) {
              logger.debug('Preview org has expired', {
                username: previewOrg.username,
                expiresAt,
                currentTime: now.toISOString()
              });
              continue;
            }
          }

          // Return the first preview org whose source org matches the current default org
          if (sourceOrgId === currentOrgId) {
            logger.debug('Preview org source matches current org', { sourceOrgId, currentOrgId });
            return previewOrgInstance;
          } else {
            logger.debug('Preview org source does not match current org', { sourceOrgId, currentOrgId });
          }
        }
      }
    }
    return undefined;
  }
}

/**
 * Delete a preview org by removing its auth and config
 */
const deletePreviewOrg = async (org: Org): Promise<void> => {
  const username = org.getUsername()!;
  const orgId = org.getOrgId();
  logger.info('Deleting org', { username });
  await removeUsername(username);
  await removePreviewConfig(orgId);
};

const removeUsername = async (username: string) => {
  try {
    logger.debug(`Removing user name: ${username}`);
    const authRemover = await AuthRemover.create();
    await authRemover.removeAuth(username);
  } catch (err) {
    const error = err as Error;
    logger.warn(`Failed to remove auth config: ${error.message}`);
  }
};

/**
 * Remove PreviewOrg config file
 */
const removePreviewConfig = async (orgId: string): Promise<void> => {
  try {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

    if (await config.exists()) {
      await config.unlink();
      logger.info(`Removed preview config: ${config.getPath()}`);
    } else {
      logger.debug(`Preview config not found (may have been already removed): ${orgId}`);
    }
  } catch (err) {
    const error = err as Error;
    logger.warn(`Failed to remove preview config: ${error.message}`);
  }
};

const isAccessTokenValid = async (org: Org): Promise<boolean> => {
  const authInfo = await AuthInfo.create({ username: org.getUsername() });

  const connection = await Connection.create({ authInfo });

  // Check if the access token is valid
  try {
    await connection.refreshAuth();
    return true;
  } catch {
    return false;
  }
};
