import { Org, User, UserFields } from '@salesforce/core';
import { Logger, isSalesforceError } from '@salesforce/salesforcedx-preview-core';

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
 * Create User and retrieve user fields from org
 */
async function createUserFromOrg(org: Org): Promise<{ user: User; fields: UserFields }> {
  const username = org.getUsername()!;
  const user: User = await User.create({ org });
  const fields: UserFields = await user.retrieve(username);

  return { user, fields };
}

export const assignPermset = async (org: Org, permsetNames: string[]) => {
  logger.info(`Assigning ${permsetNames.length} permset(s) to ${org.getUsername()}`, { permsetNames });

  const { user, fields } = await createUserFromOrg(org);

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
        throw error;
      }
    }
  }

  logger.info(`Permission set assignment complete: ${assignedCount} assigned, ${skippedCount} already assigned`);
};
