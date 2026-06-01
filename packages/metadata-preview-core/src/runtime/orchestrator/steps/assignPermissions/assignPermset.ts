import { Connection, Org, User, UserFields } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { isSalesforceError } from '../../../../sdk/salesforceError';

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
 * Create User and retrieve user fields from a connection.
 *
 * Phase 4c: takes a `Connection` directly. `User.create({ org })` requires an
 * `Org` instance, so this is the second `Org.create({ connection })` site we
 * add — but it's still inside the runtime, which the boundary grep tolerates
 * because it's required by `User.create` API surface.
 */
async function createUserFromConnection(connection: Connection): Promise<{ user: User; fields: UserFields }> {
  const username = connection.getUsername()!;
  const org = await Org.create({ connection });
  const user: User = await User.create({ org });
  const fields: UserFields = await user.retrieve(username);
  return { user, fields };
}

/**
 * Assign permission sets to the connection's user. Phase 4c signature: takes
 * a `Connection` instead of `Org`.
 */
export const assignPermset = async (connection: Connection, permsetNames: string[], rootLogger: ILogger) => {
  const logger = rootLogger.child('AssignPermset');
  logger.info(`Assigning ${permsetNames.length} permset(s) to ${connection.getUsername()}`, { permsetNames });

  const { user, fields } = await createUserFromConnection(connection);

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
