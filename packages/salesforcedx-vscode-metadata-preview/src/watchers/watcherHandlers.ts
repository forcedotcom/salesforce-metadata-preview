import { ILogger, OrgManager } from '@salesforce/metadata-preview-core';
import * as vscode from 'vscode';

export const registerWatcherEvents = (watcher: vscode.FileSystemWatcher, orgManager: OrgManager, logger: ILogger) => {
  // Discard the org on any of these events once deploy and preview is done in a preview org
  watcher.onDidChange(async uri => {
    logger.info(`Changed: ${uri.fsPath}`);
    try {
      await orgManager.markPreviewOrgDirty();
    } catch (error) {
      logger.error('Failed to mark preview org as dirty', error instanceof Error ? error : undefined);
    }
  });
  watcher.onDidCreate(async uri => {
    logger.info(`Created: ${uri.fsPath}`);
    try {
      await orgManager.markPreviewOrgDirty();
    } catch (error) {
      logger.error('Failed to mark preview org as dirty', error instanceof Error ? error : undefined);
    }
  });
  watcher.onDidDelete(async uri => {
    logger.info(`Deleted: ${uri.fsPath}`);
    try {
      await orgManager.deleteAllPreviewOrgs();
    } catch (error) {
      logger.error('Failed to delete preview orgs', error instanceof Error ? error : undefined);
    }
  });
};
