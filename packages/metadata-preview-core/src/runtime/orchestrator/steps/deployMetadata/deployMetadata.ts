import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';

/**
 * Deploy a project's `{ fsPaths }` (from `IProjectFiles.getSourcePaths()`) to
 * the given preview-org connection. `username` is for logging only.
 *
 * `reportComponentCount`, when supplied, is invoked with the attempted component
 * count the moment the ComponentSet is built — BEFORE the deploy round-trip — so
 * a caller can record deploy scale even if the deploy later times out or the
 * transport fails with no DeployResult to read the count from.
 */
export const deployMetadata = async (
  connection: Connection,
  sourcePaths: { fsPaths: string[] },
  rootLogger: ILogger,
  timeout?: number,
  username?: string,
  reportComponentCount?: (count: number) => void
) => {
  const logger = rootLogger.child('DeployMetadataService');
  // Log the human username, not `connection.getUsername()` — on a preview
  // connection that returns the synthetic `<orgId>!preview` placeholder, not a
  // real username.
  logger.debug(`Deploying metadata to org/username: ${username ?? '<preview-org>'}`);

  const componentSet = ComponentSet.fromSource(sourcePaths.fsPaths);
  // Surface the attempted count now, before the round-trip, so deploy scale is
  // known even on a no-response failure below (timeout / transport / auth).
  reportComponentCount?.(componentSet.size);
  const deploy = await componentSet.deploy({
    usernameOrConnection: connection,
    apiOptions: {
      rest: true,
      rollbackOnError: true
    }
  });

  let timedOut = false;
  let timeoutId: NodeJS.Timeout | undefined;

  // Log deploy progress on each poll.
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
