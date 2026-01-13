import * as path from 'path';
import * as fs from 'fs';
import { Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';
import { createOrgUtils, OrgUtilsContext } from './orgUtils';
import { OrgManager } from './orgManager';

export class PreviewOrchestrator {
  private uiService: UIService;
  private orgUtils: OrgUtilsContext;
  private orgManager: OrgManager;

  private logger: Logger = new Logger('PreviewOrchestrator');

  constructor(uiService: UIService, orgManager: OrgManager) {
    this.uiService = uiService;
    this.orgManager = orgManager;
    this.orgUtils = createOrgUtils(uiService);
  }

  async setupPreviewOrg(projectSourcePath: string, assignPermsets: boolean = false): Promise<OrgInfo | undefined> {
    // Create a preview org if not available
    let orgInfo;
    try {
      orgInfo = await this.orgManager.getOrCreatePreviewOrg(this.uiService);
    } catch (error) {
      this.logger.error('Failed to get or create preview org', error);
      this.uiService.showError(`Failed to get or create preview org: ${error}`);
      return;
    }

    if (!orgInfo) {
      this.logger.warn('No org selected for preview');
      this.uiService.showError('No org selected for preview');
      return;
    }

    // Deploy current metadata to the org
    let deploySuccessful = false;

    try {
      this.logger.info('Deploying metadata', { projectSourcePath });
      const deployResult = await this.orgUtils.deployMetadata(orgInfo, projectSourcePath);
      deploySuccessful = deployResult?.response?.success ?? false;
    } catch (error) {
      this.logger.error('Failed to deploy metadata', error);
      this.uiService.showError(`Failed to deploy metadata: ${error}`);
      return;
    }

    if (!deploySuccessful) {
      this.logger.error('Deployment failed');
      this.uiService.showError('Deployment failed. Preview will not be opened.');
      return;
    }

    // Assign permsets if requested
    if (assignPermsets) {
      const permsetPath = path.join(projectSourcePath, 'permissionsets');

      if (fs.existsSync(permsetPath)) {
        try {
          const permsetFiles = fs
            .readdirSync(permsetPath)
            .filter(file => file.endsWith('.permissionset-meta.xml'))
            .map(file => file.replace('.permissionset-meta.xml', ''));

          if (permsetFiles.length > 0) {
            this.logger.info('Found permission sets to assign', { permsets: permsetFiles });
            await this.orgUtils.assignPermset(orgInfo, permsetFiles);
          } else {
            this.logger.debug('No permission sets found to assign');
          }
        } catch (error) {
          this.logger.error('Failed to assign permission sets', error);
          this.uiService.showError(`Failed to assign permission sets: ${error}`);
          return;
        }
      } else {
        this.logger.debug('Permission sets directory does not exist', { permsetPath });
      }
    }

    return orgInfo;
  }
}
