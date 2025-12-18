import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { createOrgUtils } from '@salesforce/salesforcedx-preview-org-utils';
import { PluginManager } from '../framework/pluginManager';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';

export const previewMetadata = (pluginManager: PluginManager, uiService: UIService) => {
  const logger = new Logger('PreviewMetadataCommand');
  const orgUtils = createOrgUtils(uiService);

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
    let orgInfo;
    try {
      orgInfo = await orgUtils.getOrCreatePreviewOrg();
    } catch (error) {
      logger.error('Failed to get or create preview org', error);
      uiService.showError(`Failed to get or create preview org: ${error}`);
      return;
    }

    if (!orgInfo) {
      logger.warn('No org selected for preview');
      uiService.showError('No org selected for preview');
      return;
    }

    // Deploy current metadata to the org
    let deploySuccessful = false;
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (workspaceRoot) {
      const projectSourcePath = path.join(workspaceRoot, DEFAULT_PROJECT_SOURCE);

      if (fs.existsSync(projectSourcePath)) {
        try {
          logger.info('Deploying metadata', { projectSourcePath });
          const deployResult = await orgUtils.deployMetadata(orgInfo, projectSourcePath);
          deploySuccessful = deployResult?.response?.success ?? false;
        } catch (error) {
          logger.error('Failed to deploy metadata', error);
          uiService.showError(`Failed to deploy metadata: ${error}`);
          return;
        }
      } else {
        logger.warn('Project source path does not exist', { projectSourcePath });
        uiService.showWarning(`Project source path does not exist: ${projectSourcePath}`);
      }
    } else {
      logger.warn('No workspace folder found');
      uiService.showWarning('No workspace folder found for deployment');
    }

    if (!deploySuccessful) {
      logger.error('Deployment failed');
      uiService.showError('Deployment failed. Preview will not be opened.');
      return;
    }

    // Assign permsets
    if (workspaceRoot) {
      const permsetPath = path.join(workspaceRoot, DEFAULT_PROJECT_SOURCE, 'permissionsets');

      if (fs.existsSync(permsetPath)) {
        try {
          const permsetFiles = fs
            .readdirSync(permsetPath)
            .filter(file => file.endsWith('.permissionset-meta.xml'))
            .map(file => file.replace('.permissionset-meta.xml', ''));

          if (permsetFiles.length > 0) {
            logger.info('Found permission sets to assign', { permsets: permsetFiles });
            await orgUtils.assignPermset(orgInfo, permsetFiles);
          } else {
            logger.debug('No permission sets found to assign');
          }
        } catch (error) {
          logger.error('Failed to assign permission sets', error);
          uiService.showError(`Failed to assign permission sets: ${error}`);
          return;
        }
      } else {
        logger.debug('Permission sets directory does not exist', { permsetPath });
      }
    }

    // Open preview
    try {
      logger.info('Opening preview', { org: orgInfo.orgAlias || orgInfo.username });
      await plugin.openPreview(orgInfo, filePath);
      logger.info('Preview opened successfully');
    } catch (error) {
      logger.error('Failed to open preview', error);
      uiService.showError(`Failed to open preview: ${error}`);
      console.error('Preview error:', error);
    }
  });
};
