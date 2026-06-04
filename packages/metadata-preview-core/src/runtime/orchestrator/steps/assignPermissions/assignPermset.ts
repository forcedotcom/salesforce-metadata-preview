import { Connection, Org, User } from '@salesforce/core';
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
 * Assign permission sets to the preview-org user.
 *
 * `userId` is the preview user's 15/18-char Id (`PreviewOrgRecord.userId`,
 * captured from `PreviewOrgInfo.User` at create time) — passed in rather than
 * resolved here on purpose. The two obvious "resolve it from the connection"
 * routes both fail on a preview connection:
 *   - `connection.identity()` hits `/services/oauth2/...` which the scoped
 *     preview-org token rejects (`Bad_Id` / `ERROR_HTTP_404`).
 *   - `User.retrieve(username)` internally does `AuthInfo.create({ username })`,
 *     re-reading the global `~/.sfdx` auth store — breaks host-agnosticism and
 *     anyway `getUsername()` returns the opaque token here, not a username.
 * Since the id is already known and persisted, we use it directly: no identity
 * call, no auth-store read. `User.create({ org })` + `assignPermissionSets`
 * only needs the org-wrapped connection (`PermissionSetAssignment.init(org)`),
 * which works fine over the in-memory preview connection.
 *
 * `username` is used only for the log line.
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
