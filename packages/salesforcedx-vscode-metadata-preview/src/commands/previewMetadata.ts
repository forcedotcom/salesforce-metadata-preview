import * as vscode from 'vscode';
import { PluginManager } from '../framework/pluginManager';
import { Logger } from '../logger/Logger';
import { getOrCreatePreviewOrg } from '@salesforce/salesforcedx-utils-preview-org';

export const previewMetadata = (pluginManager: PluginManager) => {
  const logger = new Logger('PreviewMetadataCommand');

  return vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
    logger.info('Preview metadata command invoked');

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
      logger.warn('No file selected for preview');
      vscode.window.showErrorMessage('No file selected for preview');
      return;
    }

    logger.debug('File path for preview', { filePath });

    // Find matching plugin for the file
    const plugin = pluginManager.findPluginForFile(filePath);

    if (!plugin) {
      logger.warn('No plugin found to handle file', { filePath });
      vscode.window.showErrorMessage(`No plugin found to handle file: ${filePath}`);
      return;
    }

    logger.info(`Found plugin for file`, { plugin: plugin.metadata.name, filePath });
    console.log(`Found plugin: ${plugin.metadata.name} for file: ${filePath}`);

    // Get org info
    try {
      const orgInfo = await getOrCreatePreviewOrg();
      if (!orgInfo) {
        logger.warn('No org selected for preview');
        vscode.window.showErrorMessage('No org selected for preview');
        return;
      }

      logger.info('Opening preview', { org: orgInfo.orgAlias || orgInfo.username });
      // Use the plugin to open preview
      await plugin.openPreview(orgInfo, filePath);
      logger.info('Preview opened successfully');
    } catch (error) {
      logger.error('Failed to preview metadata', error);
      vscode.window.showErrorMessage(`Failed to preview metadata: ${error}`);
      console.error('Preview error:', error);
    }
  });
};
