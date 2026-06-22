import { Connection, Org, User } from '@salesforce/core';
import { ILogger } from '../../../../sdk/logger';
import { isSalesforceError } from '../../../../sdk/salesforceError';

/** True when the assignment failed only because the permset is already assigned. */
function isDuplicatePermsetError(error: unknown): boolean {
  if (!isSalesforceError(error)) {
    return false;
  }

  const isDuplicateCode = error.errorCode === 'DUPLICATE_VALUE';
  const isDuplicateMessage = error.message.includes('Duplicate PermissionSetAssignment');

  return isDuplicateCode && isDuplicateMessage;
}

/**
 * Assign permission sets to the preview-org user.
 *
 * `userId` is passed in (from `PreviewOrgRecord.userId`) rather than resolved
 * from the connection because the obvious routes both fail on a preview
 * connection: `connection.identity()` is rejected by the scoped token, and
 * `User.retrieve(username)` re-reads the global `~/.sfdx` store (and the
 * connection's `getUsername()` is the synthetic `<orgId>!preview` placeholder,
 * not a real username). The
 * assignment itself (`User.assignPermissionSets`) works fine over the in-memory
 * connection. `username` is used only for logging.
 */
export const assignPermset = async (
  connection: Connection,
  userId: string,
  username: string,
  permsetNames: string[],
  rootLogger: ILogger
) => {
  const logger = rootLogger.child('AssignPermset');
  logger.info(`Assigning ${permsetNames.length} permset(s) to ${username}`, { permsetNames });

  if (!userId) {
    throw new Error('Preview-org record is missing userId; cannot assign permission sets');
  }

  const org = await Org.create({ connection });
  const user: User = await User.create({ org });

  let assignedCount = 0;
  let skippedCount = 0;

  for (const permset of permsetNames) {
    try {
      await user.assignPermissionSets(userId, [permset]);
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
