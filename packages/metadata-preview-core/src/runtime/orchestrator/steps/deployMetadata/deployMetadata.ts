import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { Org } from '@salesforce/core';
import { ILogger, IFileSystem } from '../../../../sdk';
import { FileSystemTreeContainer } from '../../../utils/fileSystemTreeContainer';

export type DeployProgressCallback = (current: number, total: number, status: string) => void;

export const deployMetadata = async (
  org: Org,
  projectSource: string,
  fileSystem: IFileSystem,
  logger: ILogger,
  timeout?: number,
  onProgress?: DeployProgressCallback
) => {
  if (!org) {
    throw new Error('Org object is null or undefined');
  }

  const connection = org.getConnection();

  if (!connection) {
    logger.error('No connection available from org');
    throw new Error('No connection available from org object');
  }

  const treeContainer = new FileSystemTreeContainer(fileSystem);

  // Use ComponentSet.fromSource with custom tree (platform-agnostic!)
  const componentSet = ComponentSet.fromSource({
    fsPaths: [projectSource],
    tree: treeContainer
  });

  // Set explicit apiVersion to avoid reading sfdx-project.json from disk
  componentSet.apiVersion = connection.version || connection.getApiVersion();

  const deploy = await componentSet.deploy({
    usernameOrConnection: connection,
    apiOptions: {
      rest: true,
      rollbackOnError: true
    }
  });

  let timedOut = false;
  let timeoutId: NodeJS.Timeout | undefined;
  interface DeployUpdateResponse {
    status: string;
    numberComponentsDeployed: number;
    numberComponentsTotal: number;
  }

  const updateHandler = (response: DeployUpdateResponse) => {
    if (timedOut) {
      return;
    }
    const { status, numberComponentsDeployed, numberComponentsTotal } = response;
    logger.info(`Deployment: ${status} (${numberComponentsDeployed}/${numberComponentsTotal})`);

    // Call progress callback if provided
    onProgress?.(numberComponentsDeployed, numberComponentsTotal, status);
  };

  const finishHandler = () => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = undefined;
    }
  };

  deploy.onUpdate(updateHandler);
  deploy.onFinish(finishHandler);

  try {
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

      try {
        deployResult = await Promise.race([deploy.pollStatus(), timeoutPromise]);
        // Clear timeout immediately when pollStatus wins the race
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = undefined;
        }
      } catch (error) {
        // Clear timeout on any error (including timeout rejection)
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = undefined;
        }
        // Note: Connection credentials are managed by the Org object passed in
        // and cleaned up when the Org goes out of scope. No explicit cleanup needed here.
        throw error;
      }
    } else {
      deployResult = await deploy.pollStatus();
    }

    if (!deployResult.response.success) {
      const failures = deployResult.response.details?.componentFailures;
      const errorMessage = failures ? `Deployment failed: ${JSON.stringify(failures, null, 2)}` : 'Deployment failed';
      logger.error(errorMessage);
    }
    return deployResult;
  } finally {
    // Event listeners are automatically cleaned up when deploy completes
    // The SDR library handles cleanup internally
  }
};
