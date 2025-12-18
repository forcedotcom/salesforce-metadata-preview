import { Org } from '@salesforce/core';
import { Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('CreateOrgService');

export async function getOrCreatePreviewOrg(uiService: UIService): Promise<OrgInfo | undefined> {
  // TODO: Code to create preview orgs
  // Returning current org for now
  logger.info('Getting or creating preview org');
  return uiService.withProgress('Getting org info...', async () => {
    return getOrgInfo();
  });
}

/**
 * Get Salesforce org info and authentication details
 *
 * @param orgAlias - Optional org alias or username, uses default org if not provided
 * @returns Promise resolving to org info or undefined if authentication fails
 */
export async function getOrgInfo(orgAlias?: string): Promise<OrgInfo | undefined> {
  logger.debug('Getting org info', { orgAlias });
  const org = await createOrg(orgAlias);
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

async function createOrg(orgAlias?: string): Promise<Org | undefined> {
  try {
    if (!orgAlias) {
      logger.debug('Creating org with default credentials');
      return await Org.create({});
    }
    logger.debug('Creating org with alias', { orgAlias });
    return await Org.create({ aliasOrUsername: orgAlias });
  } catch (error) {
    logger.error('Failed to get SF org info', error);
  }
}
