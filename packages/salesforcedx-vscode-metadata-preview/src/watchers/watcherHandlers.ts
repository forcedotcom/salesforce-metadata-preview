import { Logger } from '@salesforce/salesforcedx-preview-core';
import { OrgManager } from '@salesforce/salesforcedx-preview-org-utils';
import * as vscode from 'vscode';

const logger = new Logger('WatchHandlers');

export const registerWatcherEvents = (watcher: vscode.FileSystemWatcher, orgManager: OrgManager) => {
  // Discard the org on any of these events once deploy and preview is done in a preview org
  watcher.onDidChange(async uri => {
    logger.info(`Changed: ${uri.fsPath}`);
    try {
      await orgManager.markPreviewOrgDirty();
    } catch (error) {
      logger.error('Failed to mark preview org as dirty', error);
    }
  });
  watcher.onDidCreate(async uri => {
    logger.info(`Created: ${uri.fsPath}`);
    try {
      await orgManager.markPreviewOrgDirty();
    } catch (error) {
      logger.error('Failed to mark preview org as dirty', error);
    }
  });
  watcher.onDidDelete(async uri => {
    logger.info(`Deleted: ${uri.fsPath}`);
    try {
      await orgManager.deleteAllPreviewOrgs();
    } catch (error) {
      logger.error('Failed to delete preview orgs', error);
    }
  });
};
