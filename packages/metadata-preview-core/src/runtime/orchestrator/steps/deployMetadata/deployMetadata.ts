import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';

/**
 * Deploy a project's source paths to a connection.
 *
 * Takes a `Connection` directly. `sourcePaths` is the value returned by
 * `IProjectFiles.getSourcePaths()` — always an `{ fsPaths: string[] }` shape.
 * `rootLogger` is the engine-scoped logger; this function tags it with
 * `DeployMetadataService`.
 */
export const deployMetadata = async (
  connection: Connection,
  sourcePaths: { fsPaths: string[] },
  rootLogger: ILogger,
  timeout?: number,
  username?: string
) => {
  const logger = rootLogger.child('DeployMetadataService');
  // Log the human username, not `connection.getUsername()` — a preview
  // connection is built from the access token, so getUsername() would return
  // the opaque token (a credential we must never log).
  logger.debug(`Deploying metadata to org/username: ${username ?? '<preview-org>'}`);

  const componentSet = ComponentSet.fromSource(sourcePaths.fsPaths);
  const deploy = await componentSet.deploy({
    usernameOrConnection: connection,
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
      timeoutId.unref();
    });

    try {
      deployResult = await Promise.race([deploy.pollStatus(), timeoutPromise]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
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
