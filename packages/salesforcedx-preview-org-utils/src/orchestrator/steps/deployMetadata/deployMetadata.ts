import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Org } from '@salesforce/core';
import { Logger } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('DeployMetadataService');

export const deployMetadata = async (org: Org, projectSource: string) => {
  logger.debug(`Deploying metadata to org/username: ${org.getUsername()}`);

  const deploy = await ComponentSet.fromSource(projectSource).deploy({
    usernameOrConnection: org.getUsername()!,
    apiOptions: {
      rest: true,
      rollbackOnError: true
    }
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
};
