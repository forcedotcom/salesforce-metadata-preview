import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrchestrator, OrgManager } from '@salesforce/salesforcedx-preview-org-utils';
import { PluginManager } from '../framework/pluginManager';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';

export const previewMetadata = (pluginManager: PluginManager, uiService: UIService, orgManager: OrgManager) => {
  const logger = new Logger('PreviewMetadataCommand');
  const orchestrator = new PreviewOrchestrator(uiService, orgManager);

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

    // Setup preview org (get org, deploy metadata, assign permsets if needed)
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      logger.warn('No workspace folder found');
      uiService.showWarning('No workspace folder found for deployment');
      return;
    }

    const projectSourcePath = path.join(workspaceRoot, DEFAULT_PROJECT_SOURCE);
    if (!fs.existsSync(projectSourcePath)) {
      logger.warn('Project source path does not exist', { projectSourcePath });
      uiService.showWarning(`Project source path does not exist: ${projectSourcePath}`);
      return;
    }

    const orgInfo = await orchestrator.setupPreviewOrg(projectSourcePath, plugin.metadata.assignPermsets ?? false);

    if (!orgInfo) {
      logger.warn('Failed to setup preview org');
      return;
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
