import { Org } from '@salesforce/core';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { createOrchestratorUtils, OrchestratorUtilsContext } from './orchestratorUtils/utils';
import { OrgManager } from './orgManager';
import { PermissionSetScanner } from './accessService/permissionSetScanner';

export class PreviewOrchestrator {
  private readonly uiService: UIService;
  private readonly orchestratorUtils: OrchestratorUtilsContext;
  private readonly orgManager: OrgManager;
  private readonly permissionSetScanner: PermissionSetScanner;

  private readonly logger: Logger = new Logger('PreviewOrchestrator');

  constructor(uiService: UIService, orgManager: OrgManager) {
    this.uiService = uiService;
    this.orgManager = orgManager;
    this.orchestratorUtils = createOrchestratorUtils(uiService);
    this.permissionSetScanner = new PermissionSetScanner();
  }

  /**
   * Centralized error handling for preview orchestration operations
   */
  private handleError(message: string, error: unknown): void {
    this.logger.error(message, error);
    this.uiService.showError(`${message}: ${error}`);
  }

  async setupPreviewOrg(projectSourcePath: string, assignPermsets: boolean = false): Promise<Org | undefined> {
    // Create a preview org if not available
    let org;
    try {
      org = await this.orgManager.getOrCreatePreviewOrg();
    } catch (error) {
      this.handleError('Failed to get or create preview org', error);
      return;
    }

    if (!org) {
      this.logger.warn('No org selected for preview');
      this.uiService.showError('No org selected for preview');
      return;
    }

    // Deploy current metadata to the org
    let deploySuccessful = false;

    try {
      this.logger.info('Deploying metadata', { projectSourcePath });
      const deployResult = await this.orchestratorUtils.deployMetadata(org, projectSourcePath);
      deploySuccessful = deployResult?.response?.success ?? false;
    } catch (error) {
      this.handleError('Failed to deploy metadata', error);
      return;
    }

    if (!deploySuccessful) {
      this.logger.error('Deployment failed');
      this.uiService.showError('Deployment failed. Preview will not be opened.');
      return;
    }

    // Assign permsets if requested
    if (assignPermsets) {
      try {
        const permsetFiles = this.permissionSetScanner.scanPermissionSets(projectSourcePath);

        if (permsetFiles.length > 0) {
          this.logger.info('Assigning permission sets', { permsets: permsetFiles });
          await this.orchestratorUtils.assignPermset(org, permsetFiles);
        } else {
          this.logger.debug('No permission sets found to assign');
        }
      } catch (error) {
        this.handleError('Failed to assign permission sets', error);
        return;
      }
    }

    return org;
  }
}
