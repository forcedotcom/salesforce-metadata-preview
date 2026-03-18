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
import { PreviewOrgConfig, PreviewOrgFields } from '../config/previewOrgConfig';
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
    // const isDeploymentDone = previewOrg && await isDeploymentDoneInCurrentOrg(previewOrg.orgId);
    // Add !isDeployment done in below if condition
    if (previewOrg && (await isAccessTokenValid(previewOrg))) {
      logger.info('Returning existing preview org', { username: previewOrg.getUsername() });
      return previewOrg;
    }

    logger.info('Creating a new preview org');
    // TODO: Call createOrg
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
      const username = previewOrg.getUsername()!;
      const orgId = previewOrg.getOrgId();
      logger.info('Deleting org', { username });
      // TODO: Call discardOrg
      // do we need to wrap the process in uiService.withProgress or should this be hidden from user?
      await removeUsername(username);
      await removePreviewConfig(orgId);
    } else {
      logger.debug('No org to delete');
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

const isDeploymentDoneInCurrentOrg = async (orgId: string): Promise<boolean> => {
  const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

  return !!config.get('isDeploymentDone');
};

const isAccessTokenValid = async (org: Org): Promise<boolean> => {
  const authInfo = await AuthInfo.create({ username: org.getUsername() });

  const connection = await Connection.create({ authInfo });

  // Check if the access token is valid
  try {
    await connection.refreshAuth();
    return true;
  } catch (_) {
    return false;
  }
};
