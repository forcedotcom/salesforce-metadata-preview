import { UIService, OrgInfo } from '@salesforce/salesforcedx-preview-core';
import { deployMetadata as deployMetadataImpl } from '../deployService/deployMetadata';
import { assignPermset as assignPermsetImpl } from '../accessService/assignPermset';

/**
 * Context class that provides access to orchestrator utility services with a shared UIService instance
 */
export class OrchestratorUtilsContext {
  constructor(private uiService: UIService) {}

  /**
   * Deploy metadata to an org
   */
  async deployMetadata(orgInfo: OrgInfo, projectSource: string) {
    return this.uiService.withProgress('Deploying metadata to org...', async () => {
      return deployMetadataImpl(orgInfo, projectSource);
    });
  }

  /**
   * Assign permission sets to a user
   */
  async assignPermset(orgInfo: OrgInfo, permsetNames: string[]) {
    return this.uiService.withProgress(`Assigning permission sets: ${permsetNames.join(', ')}...`, async () => {
      return assignPermsetImpl(orgInfo, permsetNames);
    });
  }
}

/**
 * Factory function to create an OrchestratorUtilsContext instance
 *
 * @param uiService - The UIService instance to use for all operations
 * @returns A new OrchestratorUtilsContext instance
 */
export function createOrchestratorUtils(uiService: UIService): OrchestratorUtilsContext {
  return new OrchestratorUtilsContext(uiService);
}
