import { AppPreviewService } from '../services/appPreviewService';
import * as vscode from 'vscode';
<<<<<<< Updated upstream

export const previewMetadata = () => {
=======
import { PluginManager } from '../framework/pluginManager';
import { getTargetOrg } from '../utils/orgUtils';
import { Logger } from '../logger/Logger';

export const previewMetadata = (pluginManager: PluginManager) => {
  const logger = new Logger('PreviewMetadataCommand');

>>>>>>> Stashed changes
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

<<<<<<< Updated upstream
    await handleAppMetadataPreview(filePath);
=======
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
      const orgInfo = await getTargetOrg();
      if (!orgInfo) {
        logger.warn('No org selected for preview');
        vscode.window.showErrorMessage('No org selected for preview');
        return;
      }

      logger.info('Opening preview', { org: orgInfo.alias || orgInfo.username });
      // Use the plugin to open preview
      await plugin.openPreview(orgInfo, filePath);
      logger.info('Preview opened successfully');
    } catch (error) {
      logger.error('Failed to preview metadata', error);
      vscode.window.showErrorMessage(`Failed to preview metadata: ${error}`);
      console.error('Preview error:', error);
    }
>>>>>>> Stashed changes
  });
};

async function handleAppMetadataPreview(filePath: string | undefined) {
  // extract app name from filePath. app name ends with .app-meta.xml
  const appName = filePath?.split('/').pop()?.split('.')[0];
  if (!appName) {
    vscode.window.showErrorMessage('No app name found');
    return;
  }
  await AppPreviewService.previewAppMetadata(appName);
}
