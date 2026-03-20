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
  let timeoutId: NodeJS.Timeout | undefined;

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

  deploy.onFinish(() => timeoutId && clearTimeout(timeoutId));

  // If timeout is provided, race pollStatus against timeout
  let deployResult: Awaited<ReturnType<typeof deploy.pollStatus>>;
  if (timeout) {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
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

  if (deployResult.response.success) {
    logger.info('Deploy completed');
  } else {
    logger.error(
      'Deploy completed with error',
      JSON.stringify(deployResult.response.details.componentFailures, null, 2)
    );
  }
  return deployResult;
};
