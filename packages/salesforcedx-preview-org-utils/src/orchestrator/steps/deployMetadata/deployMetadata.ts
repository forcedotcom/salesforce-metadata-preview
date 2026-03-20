import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Org } from '@salesforce/core';
import { Logger } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('DeployMetadataService');

export const deployMetadata = async (org: Org, projectSource: string, timeout?: number) => {
  logger.debug(`Deploying metadata to org/username: ${org.getUsername()}`);

  const deploy = await ComponentSet.fromSource(projectSource).deploy({
    usernameOrConnection: org.getUsername()!,
    apiOptions: {
      rest: true,
      rollbackOnError: true
    }
  });

  let timedOut = false;

  // Attach a listener to check the deploy status on each poll
  const updateHandler = (response: any) => {
    if (timedOut) {
      logger.debug('Ignoring update after timeout');
      return;
    }
    const { status, numberComponentsDeployed, numberComponentsTotal } = response;
    const progress = `${numberComponentsDeployed}/${numberComponentsTotal}`;
    const message = `Status: ${status} Progress: ${progress}`;
    logger.info(message);
  };

  deploy.onUpdate(updateHandler);

  // Attach error listener
  const errorHandler = (error: any) => {
    if (timedOut) {
      logger.debug('Ignoring error after timeout');
      return;
    }
    logger.error('Deploy error occurred', error);
  };

  deploy.onError(errorHandler);

  // If timeout is provided, race pollStatus against timeout
  let deployResult: Awaited<ReturnType<typeof deploy.pollStatus>>;
  if (timeout) {
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        // Ideally, deploy.cancel() should be called, but the issue is that deploy.cancel()
        // only uses SOAP API, which doesn't support JWT authentication
        timedOut = true;
        logger.warn(`Deploy timeout of ${timeout}ms exceeded`);
        reject(new Error(`Deployment timed out after ${timeout}ms`));
      }, timeout);
    });

    deployResult = await Promise.race([deploy.pollStatus(), timeoutPromise]);
  } else {
    deployResult = await deploy.pollStatus();
  }

  logger.info('Deploy completed', { success: deployResult.response.success });
  return deployResult;
};
