import * as vscode from 'vscode';
import { PluginManager } from '../framework/pluginManager';
import { getTargetOrg } from '../utils/orgUtils';

export const previewMetadata = (pluginManager: PluginManager) => {
  return vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
    // Determine file path
    let filePath: string | undefined;
    if (uri) {
      filePath = uri.fsPath;
    } else {
      const activeEditor = vscode.window.activeTextEditor;
      if (activeEditor) {
        filePath = activeEditor.document.uri.fsPath;
      }
    }

    if (!filePath) {
      vscode.window.showErrorMessage('No file selected for preview');
      return;
    }

    // Find matching plugin for the file
    const plugin = pluginManager.findPluginForFile(filePath);

    if (!plugin) {
      vscode.window.showErrorMessage(`No plugin found to handle file: ${filePath}`);
      return;
    }

    console.log(`Found plugin: ${plugin.metadata.name} for file: ${filePath}`);

    // Get org info
    try {
      const orgInfo = await getTargetOrg();
      if (!orgInfo) {
        vscode.window.showErrorMessage('No org selected for preview');
        return;
      }

      // Use the plugin to open preview
      await plugin.openPreview(orgInfo, filePath);
    } catch (error) {
      vscode.window.showErrorMessage(`Failed to preview metadata: ${error}`);
      console.error('Preview error:', error);
    }
  });
};
