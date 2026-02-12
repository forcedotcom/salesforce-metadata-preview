import { Org, AuthFields, StateAggregator, AuthRemover } from '@salesforce/core';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrgConfig, PreviewOrgFields } from '../config/previewOrgConfig';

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
    const previewOrg = await this.getCurrentOrg();
    // const isDeploymentDone = previewOrg && await isDeploymentDoneInCurrentOrg(previewOrg.orgId);
    // Add !isDeployment done in below if condition
    if (previewOrg) {
      logger.info('Returning existing preview org', { username: previewOrg.getUsername() });
      return previewOrg;
    }

    logger.info('Creating a new preview org');
    // TODO: Call createOrg
    // return await this.uiService.withProgress('Creating a new preview org...', async () => {
    //   return getOrg();
    //   const stateAgg = await StateAggregator.getInstance();

    //   stateAgg.orgs.update(<username of the preview org>, {
    //     isPreview: true
    //   } as PreviewAuthFields);

    //   await stateAgg.orgs.write(authFields.username!);
    // });
  }

  /**
   * Delete the current org instance
   */
  async deleteOrg(): Promise<void> {
    // Find preview org
    const previewOrg = await this.getCurrentOrg();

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
  async getCurrentOrg(): Promise<Org | undefined> {
    const stateAgg = await StateAggregator.getInstance();
    const allOrgs = await stateAgg.orgs.readAll(true);

    // Find preview org
    const previewOrg = allOrgs.find(org => (org as PreviewAuthFields).isPreview === true);
    if (previewOrg && previewOrg.username) {
      logger.debug('Found existing preview org', { username: previewOrg.username });
      return await Org.create({ aliasOrUsername: previewOrg.username });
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
