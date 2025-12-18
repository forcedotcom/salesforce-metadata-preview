import { AuthRemover } from '@salesforce/core';
import { Logger } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('DiscardOrgService');

const removeUsername = async (username: string) => {
  logger.debug(`Removing user name: ${username}`);
  const authRemover = await AuthRemover.create();
  await authRemover.removeAuth(username);
};
