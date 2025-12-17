import * as vscode from 'vscode';
import { previewMetadata } from './commands/previewMetadata';
import { Logger } from '@salesforce/salesforcedx-preview-core';
import { PluginManager } from './framework/pluginManager';
import { VSCodeUIService } from './ui/VSCodeUIService';

export function activate(context: vscode.ExtensionContext) {
  // Initialize shared output channel
  const outputChannel = vscode.window.createOutputChannel('Metadata Preview');
  Logger.initializeOutputChannel(outputChannel);

  const logger = new Logger('Extension');
  logger.info('Activating Salesforce Metadata Previewer extension');

  // Create UI service
  const uiService = new VSCodeUIService();

  // Create plugin manager (automatically loads all plugins)
  const pluginManager = new PluginManager(uiService);

  logger.info(`Loaded ${pluginManager.getPlugins().length} plugin(s)`);

  // Register command with pluginManager and uiService
  const previewMetadataCmd = previewMetadata(pluginManager, uiService);
  context.subscriptions.push(previewMetadataCmd);

  logger.info('Extension activation complete');
}

export function deactivate() {
  Logger.disposeOutputChannel();
}
