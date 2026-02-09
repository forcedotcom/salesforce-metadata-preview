import { UIService } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';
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
  async deployMetadata(org: Org, projectSource: string) {
    return this.uiService.withProgress('Deploying metadata to org...', async () => {
      return deployMetadataImpl(org, projectSource);
    });
  }

  /**
   * Assign permission sets to a user
   */
  async assignPermset(org: Org, permsetNames: string[]) {
    return this.uiService.withProgress(`Assigning permission sets: ${permsetNames.join(', ')}...`, async () => {
      return assignPermsetImpl(org, permsetNames);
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
