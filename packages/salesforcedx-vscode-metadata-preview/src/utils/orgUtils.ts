import { OrgDisplay, OrgInfo } from '@salesforce/salesforcedx-utils';

export async function getTargetOrg(): Promise<OrgInfo | undefined> {
  try {
    console.log('[OrgSelector.getTargetOrg] Checking for default org');
    const orgDisplay = new OrgDisplay();
    const orgInfo = await orgDisplay.getOrgInfo();
    if (orgInfo) {
      console.log('[OrgSelector.getTargetOrg] Found default org:', {
        username: orgInfo.username,
        alias: orgInfo.alias,
        instanceUrl: orgInfo.instanceUrl
      });
      return orgInfo;
    }
    console.log('[OrgSelector.getTargetOrg] No default org found');
  } catch (error) {
    console.error('[OrgSelector.getTargetOrg] Error getting default org:', error);
  }
}
