import { Org, StateAggregator } from '@salesforce/core';
import { Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('OrgManager');

/**
 * Manages a single preview org instance throughout its lifecycle
 */
export class OrgManager {
  private currentOrg: OrgInfo | undefined;
  private readonly uiService: UIService;

  constructor(uiService: UIService) {
    this.uiService = uiService;
  }

  /**
   * Get the current org or create a new preview org if none exists
   */
  async getOrCreatePreviewOrg(): Promise<OrgInfo | undefined> {
    if (this.currentOrg) {
      logger.info('Returning existing preview org', { username: this.currentOrg.username });
      return this.currentOrg;
    }

    // TODO: Code to create preview orgs
    // Returning current org for now
    logger.info('Getting or creating preview org');
    this.currentOrg = await this.uiService.withProgress('Getting org info...', async () => {
      return getOrgInfo();
    });

    return this.currentOrg;
  }

  /**
   * Delete the current org instance
   */
  deleteOrg(): void {
    if (this.currentOrg) {
      logger.info('Deleting org', { username: this.currentOrg.username });
      // TODO: Add actual org deletion logic here
      this.currentOrg = undefined;
    } else {
      logger.debug('No org to delete');
    }
  }

  /**
   * Get the current org if one exists
   */
  getCurrentOrg(): OrgInfo | undefined {
    return this.currentOrg;
  }
}

/**
 * Get Salesforce org info and authentication details
 *
 * @param orgAlias - Optional org alias or username, uses default org if not provided
 * @returns Promise resolving to org info or undefined if authentication fails
 */
export async function getOrgInfo(orgAlias?: string): Promise<OrgInfo | undefined> {
  logger.debug('Getting org info', { orgAlias });
  const org = await getOrgInstance(orgAlias);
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

async function getOrgInstance(orgAlias?: string): Promise<Org | undefined> {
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
