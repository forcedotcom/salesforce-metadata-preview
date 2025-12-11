import { OrgDisplay, OrgInfo } from '@salesforce/salesforcedx-utils';
import { Logger } from '../logger/Logger';

const logger = new Logger('OrgUtils');

export async function getTargetOrg(): Promise<OrgInfo | undefined> {
  try {
    logger.debug('Checking for default org');
    console.log('[OrgSelector.getTargetOrg] Checking for default org');

    const orgDisplay = new OrgDisplay();
    const orgInfo = await orgDisplay.getOrgInfo();

    if (orgInfo) {
      logger.info('Found default org', {
        username: orgInfo.username,
        alias: orgInfo.alias,
        instanceUrl: orgInfo.instanceUrl
      });
      console.log('[OrgSelector.getTargetOrg] Found default org:', {
        username: orgInfo.username,
        alias: orgInfo.alias,
        instanceUrl: orgInfo.instanceUrl
      });
      return orgInfo;
    }

    logger.warn('No default org found');
    console.log('[OrgSelector.getTargetOrg] No default org found');
  } catch (error) {
    logger.error('Error getting default org', error);
    console.error('[OrgSelector.getTargetOrg] Error getting default org:', error);
  }
}
