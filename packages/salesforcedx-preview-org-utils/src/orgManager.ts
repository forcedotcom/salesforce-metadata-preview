import { Org, AuthFields, StateAggregator, AuthRemover } from '@salesforce/core';
import { Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrgConfig, PreviewOrgFields } from './config/previewOrgConfig';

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
  async getOrCreatePreviewOrg(): Promise<OrgInfo | undefined> {
    // Find preview org
    const previewOrg = await this.getCurrentOrg();
    // const isDeploymentDone = previewOrg && await isDeploymentDoneInCurrentOrg(previewOrg.orgId);
    // Add !isDeployment done in below if condition
    if (previewOrg) {
      logger.info('Returning existing preview org', { username: previewOrg.username });
      return previewOrg;
    }

    logger.info('Creating a new preview org');
    // TODO: Call createOrg
    // return await this.uiService.withProgress('Creating a new preview org...', async () => {
    //   return getOrgInfo();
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
      logger.info('Deleting org', { username: previewOrg.username });
      // TODO: Call discardOrg
      // do we need to wrap the process in uiService.withProgress or should this be hidden from user?
      await removeUsername(previewOrg.username);
      await removePreviewConfig(previewOrg.orgId);
    } else {
      logger.debug('No org to delete');
    }
  }

  /**
   * Get the current org if one exists
   */
  async getCurrentOrg(): Promise<OrgInfo | undefined> {
    const stateAgg = await StateAggregator.getInstance();
    const allOrgs = await stateAgg.orgs.readAll(true);

    // Find preview org
    const previewOrg = allOrgs.find(org => (org as PreviewAuthFields).isPreview === true);
    if (previewOrg && previewOrg.username) {
      logger.debug('Found existing preview org', { username: previewOrg.username });
      return await getOrgInfo(previewOrg.username);
    }
    return undefined;
  }
}

/**
 * Get Salesforce org info and authentication details
 *
 * @param orgAlias - Optional org alias or username, uses default org if not provided
 * @returns Promise resolving to org info or undefined if authentication fails
 */
async function getOrgInfo(orgAlias?: string): Promise<OrgInfo | undefined> {
  logger.debug('Getting org info', { orgAlias });
  const org = await Org.create({ aliasOrUsername: orgAlias });
  if (!org) {
    logger.warn('Failed to create org instance');
    return;
  }

  const connection = org.getConnection();
  const authInfo = connection.getAuthInfo();
  const authFields = authInfo.getFields();

  const orgInfo: OrgInfo = {
    apiVersion: connection.getApiVersion(),
    orgId: authFields.orgId ?? '',
    instanceUrl: connection.instanceUrl,
    username: authFields.username ?? '',
    accessToken: connection.accessToken ?? '',
    orgAlias
  };

  logger.info('Retrieved org info', { username: orgInfo.username, orgId: orgInfo.orgId });
  return orgInfo;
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
