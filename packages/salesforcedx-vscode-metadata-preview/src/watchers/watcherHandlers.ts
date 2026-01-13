import { Logger } from '@salesforce/salesforcedx-preview-core';
import { OrgManager } from '@salesforce/salesforcedx-preview-org-utils';
import * as vscode from 'vscode';

const logger = new Logger('WatchHandlers');

export const registerWatcherEvents = (watcher: vscode.FileSystemWatcher, orgManager: OrgManager) => {
  // Discard the org on any of these events once deploy and preview is done in a preview org
  watcher.onDidChange(uri => {
    logger.info(`Changed: ${uri.fsPath}`);
    // TODO: orgManager.deleteOrg();
  });
  watcher.onDidCreate(uri => {
    logger.info(`Created: ${uri.fsPath}`);
    // TODO: orgManager.deleteOrg();
  });
  watcher.onDidDelete(uri => {
    logger.info(`Deleted: ${uri.fsPath}`);
    // TODO: orgManager.deleteOrg();
  });
};
