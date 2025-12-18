import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('DeployMetadataService');

export const deployMetadata = async (orgInfo: OrgInfo, projectSource: string, uiService: UIService) => {
  logger.debug(`Deploying metadata to org/username: ${orgInfo.username}`);

  return uiService.withProgress('Deploying metadata to org...', async () => {
    const deploy = await ComponentSet.fromSource(projectSource).deploy({
      usernameOrConnection: orgInfo.username
    });

    // Attach a listener to check the deploy status on each poll
    deploy.onUpdate(response => {
      const { status, numberComponentsDeployed, numberComponentsTotal } = response;
      const progress = `${numberComponentsDeployed}/${numberComponentsTotal}`;
      const message = `Status: ${status} Progress: ${progress}`;
      logger.info(message);
    });

    // Attach error listener
    deploy.onError(error => {
      logger.error('Deploy error occurred', error);
    });

    const deployResult = await deploy.pollStatus();

    logger.info('Deploy completed', { success: deployResult.response.success });
    return deployResult;
  });
};
