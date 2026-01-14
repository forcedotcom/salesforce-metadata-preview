import * as vscode from 'vscode';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrchestrator, OrgManager } from '@salesforce/salesforcedx-preview-org-utils';
import { PluginManager } from '../framework/pluginManager';
import { WorkspaceHelper } from '../utils/workspaceHelper';

export const previewMetadata = (pluginManager: PluginManager, uiService: UIService, orgManager: OrgManager) => {
  const logger = new Logger('PreviewMetadataCommand');
  const orchestrator = new PreviewOrchestrator(uiService, orgManager);

  return vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
    logger.info('Preview metadata command invoked');

    // Determine file path
    const filePath = WorkspaceHelper.getActiveFilePath(uri);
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

    // Setup preview org (get org, deploy metadata, assign permsets if needed)
    const projectSource = WorkspaceHelper.getProjectSourcePath();
    if (!projectSource) {
      logger.warn('No workspace folder found');
      uiService.showWarning('No workspace folder found for deployment');
      return;
    }

    if (!projectSource.exists) {
      logger.warn('Project source path does not exist', { projectSourcePath: projectSource.path });
      uiService.showWarning(`Project source path does not exist: ${projectSource.path}`);
      return;
    }

    const orgInfo = await orchestrator.setupPreviewOrg(projectSource.path, plugin.metadata.assignPermsets ?? false);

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
    }
  });
};
