import { AuthRemover, StateAggregator, AuthFields } from '@salesforce/core';
import { Logger } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('DiscardOrgService');

export const discardOrg = async(username: string | undefined) => {
  const stateAgg = await StateAggregator.getInstance();

  let org;

  if (username) {
    org = await stateAgg.orgs.read(username, true);
  } else {
    const allOrgs = await stateAgg.orgs.readAll(true);
    org = allOrgs.find(
      (org) => (org as AuthFields & { isPreview?: boolean }).isPreview === true
    )
  }
  if (org && org.username) {
    removeUsername(org.username);
  }

  // TODO: Remove PreviewOrg config (metadata file)
  // Follow customConfig.md file
}

const removeUsername = async (username: string) => {
  try {
    logger.debug(`Removing user name: ${username}`);
    const authRemover = await AuthRemover.create();
    await authRemover.removeAuth(username);
  } catch (err) {
    const error = err as Error;
    console.warn(`Failed to remove auth config: ${error.message}`);
  }
};


/**
 * Remove PreviewOrg config file
 */
// const removePreviewConfig = async (
//     orgId: string,
//     throwOnError: boolean
//   ): Promise<void> =>  {
//     try {
//       const config = await PreviewOrgConfig.create(
//         PreviewOrgConfig.getOptions(orgId)
//       );

//       if (await config.exists()) {
//         await config.unlink();
//         console.log(`Removed preview config: ${config.getPath()}`);
//       } else {
//         console.log(`Preview config not found (may have been already removed): ${orgId}`);
//       }
//     } catch (err) {
//       const error = err as Error;
//       if (throwOnError) throw err;
//       console.warn(`Failed to remove preview config: ${error.message}`);
//     }
//   }
