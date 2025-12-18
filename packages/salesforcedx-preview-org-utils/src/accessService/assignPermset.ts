import { Org, User, UserFields, Connection, AuthInfo } from '@salesforce/core';
import { Logger, OrgInfo, UIService } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('AssignPermset');

export const assignPermset = async (orgInfo: OrgInfo, permsetNames: string[], uiService: UIService) => {
  logger.info(`Assigning permsets ${permsetNames} to ${orgInfo.username}`);

  return uiService.withProgress(`Assigning permission sets: ${permsetNames.join(', ')}...`, async () => {
    const username = orgInfo.username;
    const connection: Connection = await Connection.create({
      authInfo: await AuthInfo.create({ username })
    });
    const org = await Org.create({ connection });
    const user: User = await User.create({ org });
    const fields: UserFields = await user.retrieve(username);
    await user.assignPermissionSets(fields.id, permsetNames);
    logger.info(`Successfully assigned permsets to ${username}`);
  });
};
