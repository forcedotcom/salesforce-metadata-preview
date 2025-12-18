import { UIService, OrgInfo } from '@salesforce/salesforcedx-preview-core';
import { getOrCreatePreviewOrg as getOrCreatePreviewOrgImpl, getOrgInfo } from './orgService/createOrg';
import { deployMetadata as deployMetadataImpl } from './deployService/deployMetadata';
import { assignPermset as assignPermsetImpl } from './accessService/assignPermset';

/**
 * Context class that provides access to org utility services with a shared UIService instance
 */
export class OrgUtilsContext {
  constructor(private uiService: UIService) {}

  /**
   * Get or create a preview org
   */
  async getOrCreatePreviewOrg(): Promise<OrgInfo | undefined> {
    return getOrCreatePreviewOrgImpl(this.uiService);
  }

  /**
   * Get org info for a specific org alias
   */
  async getOrgInfo(orgAlias?: string): Promise<OrgInfo | undefined> {
    return getOrgInfo(orgAlias);
  }

  /**
   * Deploy metadata to an org
   */
  async deployMetadata(orgInfo: OrgInfo, projectSource: string) {
    return deployMetadataImpl(orgInfo, projectSource, this.uiService);
  }

  /**
   * Assign permission sets to a user
   */
  async assignPermset(orgInfo: OrgInfo, permsetNames: string[]) {
    return assignPermsetImpl(orgInfo, permsetNames, this.uiService);
  }
}

/**
 * Factory function to create an OrgUtilsContext instance
 *
 * @param uiService - The UIService instance to use for all operations
 * @returns A new OrgUtilsContext instance
 */
export function createOrgUtils(uiService: UIService): OrgUtilsContext {
  return new OrgUtilsContext(uiService);
}
