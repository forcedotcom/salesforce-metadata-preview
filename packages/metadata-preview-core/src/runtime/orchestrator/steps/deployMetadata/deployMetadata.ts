import {
  ComponentSet,
  DestructiveChangesType,
  RegistryAccess,
  SourceComponent
} from '@salesforce/source-deploy-retrieve';
import { Connection } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { DeployedComponent } from '../../../../sdk/previewStorage';

/** A `DeployedComponent` key for O(1) set membership: `"<type>#<fullName>"`. */
const componentKey = (c: DeployedComponent): string => `${c.type}#${c.fullName}`;

/**
 * The components SDR resolved from the given source paths, as persistable
 * `{fullName, type}` identities. This IS the deploy baseline recorded after a
 * successful deploy, and the on-disk side of the next deploy's destructive diff.
 */
const sourceComponents = (componentSet: ComponentSet): DeployedComponent[] =>
  componentSet
    .getSourceComponents()
    .toArray()
    .map(c => ({ fullName: c.fullName, type: c.type.name }));

/**
 * Given the previously-deployed baseline and the components currently on disk,
 * return the components to DELETE: present in the baseline, absent on disk.
 *
 * The baseline (not a live org listing) is the delete source on purpose. The
 * preview org is a full clone of the source org, so "in the org but not on disk"
 * would be nearly the whole org. Diffing against what THIS project last deployed
 * is the only safe delete set. See `PreviewOrgRecord.deployedComponents`.
 */
export const computeDeletions = (baseline: DeployedComponent[], onDisk: DeployedComponent[]): DeployedComponent[] => {
  const onDiskKeys = new Set(onDisk.map(componentKey));
  return baseline.filter(c => !onDiskKeys.has(componentKey(c)));
};

/**
 * The outcome of a deploy: the raw SDR poll result plus the component baseline
 * that was deployed (adds/updates only, never the destructive members), so the
 * caller can persist it as the next deploy's diff baseline.
 */
export type DeployMetadataResult = {
  deployResult: Awaited<ReturnType<Awaited<ReturnType<ComponentSet['deploy']>>['pollStatus']>>;
  /** The constructive components deployed: the baseline to persist on success. */
  deployedComponents: DeployedComponent[];
};

/**
 * Deploy a project's `{ fsPaths }` (from `IProjectFiles.getSourcePaths()`) to
 * the given preview-org connection. `username` is for logging only.
 *
 * When `previousDeployedComponents` is supplied (the last-deploy baseline), any
 * component in that baseline that is no longer on disk is added to the SAME
 * deploy as a destructive (`POST`) member, so SDR writes both `package.xml`
 * (adds/updates) and `destructiveChangesPost.xml` (deletions) in one deploy.
 * Pass `[]` on the first deploy (no baseline yet): nothing to delete. Passing
 * `undefined` skips the diff entirely (constructive-only).
 */
export const deployMetadata = async (
  connection: Connection,
  sourcePaths: { fsPaths: string[] },
  rootLogger: ILogger,
  timeout?: number,
  username?: string,
  previousDeployedComponents?: DeployedComponent[]
): Promise<DeployMetadataResult> => {
  const logger = rootLogger.child('DeployMetadataService');
  // Log the human username, not `connection.getUsername()`: on a preview
  // connection that returns the synthetic `<orgId>!preview` placeholder, not a
  // real username.
  logger.debug(`Deploying metadata to org/username: ${username ?? '<preview-org>'}`);

  const componentSet = ComponentSet.fromSource(sourcePaths.fsPaths);
  // Snapshot the constructive components BEFORE adding any destructive members,
  // so the persisted baseline reflects what's on disk, not the deletions.
  const deployedComponents = sourceComponents(componentSet);

  // Destructive diff: an undefined baseline means "skip the diff" (purely
  // constructive). An empty [] is a valid baseline (nothing was deployed
  // before), so it's distinct from undefined and still runs the diff (which
  // finds no deletions).
  if (previousDeployedComponents !== undefined) {
    const deletions = computeDeletions(previousDeployedComponents, deployedComponents);
    if (deletions.length > 0) {
      logger.info(
        `Destructive diff: ${deletions.length} component(s) removed from source since last deploy; marking for delete`,
        { deletions }
      );
      // A destructive member has no files on disk, so it must be added as a
      // fileless SourceComponent whose `type` is a registry-resolved
      // MetadataType (NOT a plain {fullName, type} object). ComponentSet.add
      // early-returns for anything that isn't a SourceComponent instance, which
      // would silently drop the delete into the constructive package.xml and
      // fail the deploy with "named in package.xml, but not found in zipped
      // directory". This mirrors SDR's own ComponentSet.fromManifest.
      const registry = new RegistryAccess();
      for (const { fullName, type } of deletions) {
        // `getTypeByName` throws for a type name the registry can't resolve
        // (e.g. a type renamed/removed across an SDR upgrade leaves a stale
        // baseline entry). Skip that one deletion instead of letting it throw
        // and block every future deploy for this org: dropping a delete is
        // fail-safe (the component simply lingers), blocking all deploys is not.
        let deleted: SourceComponent;
        try {
          deleted = new SourceComponent({ name: fullName, type: registry.getTypeByName(type) });
        } catch (err) {
          logger.warn(`Skipping delete of ${type}#${fullName}: unresolved metadata type`, err);
          continue;
        }
        componentSet.add(deleted, DestructiveChangesType.POST);
      }
    }
  }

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
  return { deployResult, deployedComponents };
};
