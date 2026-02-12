import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Org } from '@salesforce/core';
import { Logger } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrgConfig } from '../../../config/previewOrgConfig';

const logger = new Logger('DeployMetadataService');

export const deployMetadata = async (org: Org, projectSource: string) => {
  logger.debug(`Deploying metadata to org/username: ${org.getUsername()}`);

  const deploy = await ComponentSet.fromSource(projectSource).deploy({
    usernameOrConnection: org.getUsername()!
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

  if (deployResult.response.success) {
    try {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(org.getOrgId()));
      config.set('isDeploymentDone', true);
      await config.write();
    } catch (err) {
      logger.warn('Failed to update deployment status in config', err);
    }
  }

  logger.info('Deploy completed', { success: deployResult.response.success });
  return deployResult;
};
