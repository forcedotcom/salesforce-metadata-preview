import { UIService, OrgInfo } from '@salesforce/salesforcedx-preview-core';
import { getOrgInfo } from './orgManager';
import { deployMetadata as deployMetadataImpl } from './deployService/deployMetadata';
import { assignPermset as assignPermsetImpl } from './accessService/assignPermset';

/**
 * Context class that provides access to org utility services with a shared UIService instance
 */
export class OrgUtilsContext {
  constructor(private uiService: UIService) {}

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
    try {
      return await this.uiService.withProgress('Deploying metadata to org...', async () => {
        return await deployMetadataImpl(orgInfo, projectSource);
      });
    } catch (error) {
      this.uiService.showError(`Failed to deploy metadata: ${error}`);
      throw error;
    }
  }

  /**
   * Assign permission sets to a user
   */
  async assignPermset(orgInfo: OrgInfo, permsetNames: string[]) {
    try {
      return await this.uiService.withProgress(`Assigning permission sets: ${permsetNames.join(', ')}...`, async () => {
        return await assignPermsetImpl(orgInfo, permsetNames);
      });
    } catch (error) {
      this.uiService.showError(`Failed to assign permission sets: ${error}`);
      throw error;
    }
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
