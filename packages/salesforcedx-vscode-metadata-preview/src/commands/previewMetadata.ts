import * as vscode from 'vscode';
import { Logger, UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrchestrator, OrgManager, OrgUtilsImpl } from '@salesforce/salesforcedx-preview-org-utils';
import { PluginManager } from '../framework/pluginManager';
import { WorkspaceHelper } from '../utils/workspaceHelper';

let isExecuting = false;

export const previewMetadata = (pluginManager: PluginManager, uiService: UIService, orgManager: OrgManager) => {
  const logger = new Logger('PreviewMetadataCommand');
  const orchestrator = new PreviewOrchestrator(uiService, orgManager);

  return vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
    logger.info('Preview metadata command invoked');

    if (isExecuting) {
      logger.info('Command already executing, ignoring duplicate request');
      uiService.showInfo('Preview is already in progress');
      return;
    }

    isExecuting = true;

    try {
      const filePath = WorkspaceHelper.getActiveFilePath(uri);
      if (!filePath) {
        logger.warn('No file selected');
        uiService.showError('No file selected for preview');
        return;
      }

      const plugin = pluginManager.findPluginForFile(filePath);
      if (!plugin) {
        logger.warn('No plugin found for file type', { filePath });
        uiService.showError('This file type is not supported for preview');
        return;
      }

      logger.info('Using plugin for preview', { plugin: plugin.metadata.name, filePath });

      const projectSource = WorkspaceHelper.getProjectSourcePath();
      if (!projectSource) {
        logger.warn('No workspace folder found');
        uiService.showWarning('No workspace folder found');
        return;
      }

      if (!projectSource.exists) {
        logger.warn('Project source path does not exist', { path: projectSource.path });
        uiService.showWarning(`Project source path does not exist: ${projectSource.path}`);
        return;
      }

      const org = await orchestrator.setupPreviewOrg(projectSource.path, plugin.metadata.assignPermsets ?? false);
      if (!org) {
        logger.warn('Preview org setup failed');
        return;
      }

      try {
        const orgUtils = new OrgUtilsImpl(org);
        const redirectUri = await uiService.withProgress('Grabbing the metadata URL...', async () => {
          return await plugin.getMetadataUIURL(orgUtils, filePath);
        });

        logger.info('Opening preview in browser', { org: org.getUsername(), redirectUri });

        await uiService.withProgress('Opening org in browser...', async () => {
          const frontDoorUrl = await orgUtils.getFrontdoorUrl(redirectUri);
          await vscode.commands.executeCommand('simpleBrowser.show', frontDoorUrl);
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error('Failed to open preview', error);
        uiService.showError(errorMessage);
      }
    } finally {
      isExecuting = false;
    }
  });
};
