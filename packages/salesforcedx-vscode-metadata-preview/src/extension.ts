import * as vscode from 'vscode';
import { previewMetadata } from './commands/previewMetadata';
import { Logger } from '@salesforce/salesforcedx-preview-core';
import { PluginManager } from './framework/pluginManager';
import { VSCodeUIService } from './ui/VSCodeUIService';
import { registerWatcherEvents } from './watchers/watcherHandlers';
import { DEFAULT_PROJECT_SOURCE } from './constants/constants';
import { OrgManager } from '@salesforce/salesforcedx-preview-org-utils';

export function activate(context: vscode.ExtensionContext) {
  // Initialize shared output channel
  const outputChannel = vscode.window.createOutputChannel('Metadata Preview');
  Logger.initializeOutputChannel(outputChannel);

  const logger = new Logger('Extension');
  logger.info('Activating Salesforce Metadata Previewer extension');

  // Create UI service
  const uiService = new VSCodeUIService();

  // Create plugin manager (automatically loads all plugins)
  const pluginManager = new PluginManager(uiService);

  logger.info(`Loaded ${pluginManager.getPlugins().length} plugin(s)`);

  // Update context for active editor to show/hide preview button
  const updatePreviewContext = (editor: vscode.TextEditor | undefined) => {
    if (editor) {
      const filePath = editor.document.uri.fsPath;
      const plugin = pluginManager.findPluginForFile(filePath);
      vscode.commands.executeCommand('setContext', 'sf.metadata.previewSupported', !!plugin);
    } else {
      vscode.commands.executeCommand('setContext', 'sf.metadata.previewSupported', false);
    }
  };

  // Update on editor change
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updatePreviewContext));

  // Update for initial active editor
  updatePreviewContext(vscode.window.activeTextEditor);

  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

  // Create an instance of org manager
  const orgManager = new OrgManager(uiService);

  if (workspaceFolder) {
    // This watches everything inside ${DEFAULT_PROJECT_SOURCE} recursively
    const pattern = new vscode.RelativePattern(workspaceFolder, `${DEFAULT_PROJECT_SOURCE}/**/*`);

    // Create the watcher using the pattern
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);

    registerWatcherEvents(watcher, orgManager);

    context.subscriptions.push(watcher);
  }

  // Register command with pluginManager, uiService, and orgManager
  const previewMetadataCmd = previewMetadata(pluginManager, uiService, orgManager);
  context.subscriptions.push(previewMetadataCmd);

  logger.info('Extension activation complete');
}

export function deactivate() {
  Logger.disposeOutputChannel();
}
