export type PreviewOrgInfo = {
  orgId: string;
  loginUrl: string;
};

export { getOrCreatePreviewOrg } from './orgService/createOrg';

export { OrgInfo } from '@salesforce/salesforcedx-preview-core';

/**
 * Creates a typed preview org descriptor. Extend this as preview-org
 * functionality grows.
 */
export const createPreviewOrgInfo = (orgId: string, loginUrl: string): PreviewOrgInfo => {
  return { orgId, loginUrl };
};
