import * as vscode from 'vscode';
import { Org } from '@salesforce/core';
import { PluginManager, IPlatformContext } from '@salesforce/metadata-preview-core';
import { PreviewOrchestrator, OrgManager } from '@salesforce/metadata-preview-core';
import { WorkspaceHelper } from '../utils/workspaceHelper';

// Track if a preview is currently executing (only one at a time)
let isPreviewExecuting = false;

export function clearExecutingPreviews(): void {
  isPreviewExecuting = false;
}

export const previewMetadata = (pluginManager: PluginManager, platform: IPlatformContext, orgManager: OrgManager) => {
  const logger = platform.logger;
  const ui = platform.ui;

  return vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
    logger.info('Preview metadata command invoked');

    try {
      if (isPreviewExecuting) {
        logger.info('Preview already executing');
        ui.showInfo('A preview is already in progress. Please wait for it to complete.');
        return;
      }

      isPreviewExecuting = true;

      const sourceOrgInfo = await platform.sourceOrgResolver.getDefaultSourceOrg();
      if (!sourceOrgInfo) {
        logger.warn('No default source org found');
        ui.showError('No default org set. Run "sf org login" or set a default org.');
        return;
      }

      let sourceOrg: Org;
      try {
        sourceOrg = await Org.create({ aliasOrUsername: sourceOrgInfo.username });
      } catch (error) {
        logger.error('Failed to load source org', error instanceof Error ? error : undefined);
        ui.showError('Failed to load source org. Check logs for details.');
        return;
      }

      const filePath = WorkspaceHelper.getActiveFilePath(uri);
      if (!filePath) {
        logger.warn('No file selected');
        ui.showError('No file selected for preview');
        return;
      }

      const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
      if (!workspaceFolder) {
        logger.warn('No workspace folder found');
        ui.showError('No workspace folder found');
        return;
      }

      const workspacePath = workspaceFolder.uri.fsPath;
      if (!filePath.startsWith(workspacePath)) {
        logger.warn('File is outside workspace boundaries');
        ui.showError('Cannot preview files outside the workspace');
        return;
      }

      const plugin = pluginManager.findPluginForFile(filePath);
      if (!plugin) {
        logger.warn('No plugin found for file type');
        ui.showError('This file type is not supported for preview');
        return;
      }

      const projectSource = WorkspaceHelper.getProjectSourcePath();
      if (!projectSource || !projectSource.exists) {
        logger.warn('Project source path does not exist');
        ui.showWarning('Project source path does not exist');
        return;
      }

      const orchestrator = new PreviewOrchestrator(platform, orgManager);

      const orgUtils = await orchestrator.setupPreviewOrg(
        sourceOrg,
        projectSource.path,
        plugin.metadata.assignPermsets ?? false
      );

      if (!orgUtils) {
        logger.warn('Preview org setup failed');
        ui.showError('Failed to setup preview org. Check logs for details.');
        return;
      }

      const redirectUri = await ui.withProgress('Grabbing the metadata URL...', async () => {
        return await plugin.getMetadataUIURL(orgUtils, filePath);
      });

      logger.info('Opening preview in browser');

      await ui.withProgress('Opening org in browser...', async () => {
        const frontDoorUrl = await orgUtils.getFrontdoorUrl(redirectUri);
        await vscode.commands.executeCommand('simpleBrowser.show', frontDoorUrl);
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to execute preview command');
      ui.showError(errorMessage);
    } finally {
      isPreviewExecuting = false;
    }
  });
};
