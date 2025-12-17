import * as vscode from 'vscode';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { getOrCreatePreviewOrg } from '@salesforce/salesforcedx-preview-org-utils';
import { PluginManager } from '../framework/pluginManager';

export const previewMetadata = (pluginManager: PluginManager, uiService: UIService) => {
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
      uiService.showError('No file selected for preview');
      return;
    }

    logger.debug('File path for preview', { filePath });

    // Find matching plugin for the file
    const plugin = pluginManager.findPluginForFile(filePath);

    if (!plugin) {
      logger.warn('No plugin found to handle file', { filePath });
      uiService.showError(`No plugin found to handle file: ${filePath}`);
      return;
    }

    logger.info(`Found plugin for file`, { plugin: plugin.metadata.name, filePath });
    console.log(`Found plugin: ${plugin.metadata.name} for file: ${filePath}`);

    // Get org info
    try {
      const orgInfo = await getOrCreatePreviewOrg();
      if (!orgInfo) {
        logger.warn('No org selected for preview');
        uiService.showError('No org selected for preview');
        return;
      }

      logger.info('Opening preview', { org: orgInfo.orgAlias || orgInfo.username });
      // Use the plugin to open preview
      await plugin.openPreview(orgInfo, filePath);
      logger.info('Preview opened successfully');
    } catch (error) {
      logger.error('Failed to preview metadata', error);
      uiService.showError(`Failed to preview metadata: ${error}`);
      console.error('Preview error:', error);
    }
  });
};
