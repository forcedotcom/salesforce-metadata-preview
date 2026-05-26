import * as vscode from 'vscode';
import { previewMetadata, clearExecutingPreviews } from './commands/previewMetadata';
import { PluginManager, OrgManager, PreviewOrgLoader } from '@salesforce/metadata-preview-core';
import { VSCodePlatformContext, VSCodeLogger } from './platform';
import { registerWatcherEvents } from './watchers/watcherHandlers';
import { DEFAULT_PROJECT_SOURCE } from './constants/constants';

let platformContext: VSCodePlatformContext | undefined;

export function activate(context: vscode.ExtensionContext) {
  // Create platform context (provides all platform services)
  platformContext = new VSCodePlatformContext(context);

  // Create plugin manager using the platform logger
  const logger = platformContext.logger;
  const pluginManager = new PluginManager(logger);
  pluginManager.loadPlugins();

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

  // Create an instance of org manager using platform services
  const orgManager = new OrgManager(platformContext, new PreviewOrgLoader());

  if (workspaceFolder) {
    // This watches everything inside ${DEFAULT_PROJECT_SOURCE} recursively
    const pattern = new vscode.RelativePattern(workspaceFolder, `${DEFAULT_PROJECT_SOURCE}/**/*`);

    // Create the watcher using the pattern
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);

    registerWatcherEvents(watcher, orgManager, logger);

    context.subscriptions.push(watcher);
  }

  // Register command with pluginManager, platform context, and orgManager
  const previewMetadataCmd = previewMetadata(pluginManager, platformContext, orgManager);
  context.subscriptions.push(previewMetadataCmd);

  logger.info('Extension activation complete');
}

export function deactivate() {
  // Clear executing previews map
  clearExecutingPreviews();

  // Dispose platform context
  if (platformContext) {
    platformContext.dispose();
    platformContext = undefined;
  }
}
