import { Org, User, UserFields } from '@salesforce/core';
import { ILogger, isSalesforceError } from '../../../../sdk';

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
 * Create User and retrieve user fields from org
 */
async function createUserFromOrg(org: Org): Promise<{ user: User; fields: UserFields; username: string }> {
  const connection = org.getConnection();
  const identity = await connection.identity();
  const username = identity.username;

  const user: User = await User.create({ org });
  const fields: UserFields = await user.retrieve(username);

  return { user, fields, username };
}

export const assignPermset = async (org: Org, permsetNames: string[], logger: ILogger) => {
  const { user, fields, username } = await createUserFromOrg(org);

  logger.info(`Assigning ${permsetNames.length} permset(s) to ${username}`);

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
        logger.error(`Failed to assign ${permset}`);
        throw error;
      }
    }
  }

  logger.info(`Permission set assignment complete: ${assignedCount} assigned, ${skippedCount} already assigned`);
};
