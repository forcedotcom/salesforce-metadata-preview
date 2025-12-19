import { Org, User, UserFields, Connection, AuthInfo } from '@salesforce/core';
import { Logger, OrgInfo, UIService, isSalesforceError } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('AssignPermset');

/**
 * Check if the error is a duplicate permission set assignment error
 */
function isDuplicatePermsetError(error: unknown): boolean {
  if (!isSalesforceError(error)) {
    return false;
  }

  const isDuplicateCode = error.errorCode === 'DUPLICATE_VALUE';
  const isDuplicateMessage = error.message.includes('Duplicate PermissionSetAssignment');

  return isDuplicateCode && isDuplicateMessage;
}

/**
 * Create User and retrieve user fields from org info
 */
async function createUserFromOrgInfo(orgInfo: OrgInfo): Promise<{ user: User; fields: UserFields }> {
  const username = orgInfo.username;
  const connection: Connection = await Connection.create({
    authInfo: await AuthInfo.create({ username })
  });
  const org = await Org.create({ connection });
  const user: User = await User.create({ org });
  const fields: UserFields = await user.retrieve(username);

  return { user, fields };
}

export const assignPermset = async (orgInfo: OrgInfo, permsetNames: string[], uiService: UIService) => {
  logger.info(`Assigning ${permsetNames.length} permset(s) to ${orgInfo.username}`, { permsetNames });

  return uiService.withProgress(`Assigning permission sets: ${permsetNames.join(', ')}...`, async () => {
    const { user, fields } = await createUserFromOrgInfo(orgInfo);

    let assignedCount = 0;
    let skippedCount = 0;

    for (const permset of permsetNames) {
      try {
        await user.assignPermissionSets(fields.id, [permset]);
        assignedCount++;
        logger.debug(`Successfully assigned ${permset} to user`);
      } catch (error: unknown) {
        if (isDuplicatePermsetError(error)) {
          // Permission set already assigned - this is fine, just skip it
          skippedCount++;
          logger.debug(`${permset} is already assigned to user, skipping`);
        } else {
          // Unexpected error - log and re-throw
          logger.error(`Failed to assign ${permset}`, error);
          uiService.showError(`Error assigning permission set ${permset}`);
          throw error;
        }
      }
    }

    logger.info(`Permission set assignment complete: ${assignedCount} assigned, ${skippedCount} already assigned`);
  });
};
