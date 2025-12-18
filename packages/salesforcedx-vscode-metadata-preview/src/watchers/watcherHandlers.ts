import { Logger } from '@salesforce/salesforcedx-preview-core';
import * as vscode from 'vscode';

const logger = new Logger('WatchHandlers');

export const registerWatcherEvents = (watcher: vscode.FileSystemWatcher) => {
  // Discard the org on any of these events once deploy and preview is done in a preview org
  watcher.onDidChange(uri => logger.info(`Changed: ${uri.fsPath}`));
  watcher.onDidCreate(uri => logger.info(`Created: ${uri.fsPath}`));
  watcher.onDidDelete(uri => logger.info(`Deleted: ${uri.fsPath}`));
};
