export type PreviewOrgInfo = {
  orgId: string;
  loginUrl: string;
};

export { createOrg } from './orgService/createOrg';

/**
 * Creates a typed preview org descriptor. Extend this as preview-org
 * functionality grows.
 */
export const createPreviewOrgInfo = (
  orgId: string,
  loginUrl: string
): PreviewOrgInfo => {
  return { orgId, loginUrl };
};

