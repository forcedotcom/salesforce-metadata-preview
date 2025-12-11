import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { previewMetadata } from './commands/previewMetadata';
<<<<<<< Updated upstream

export function activate(context: vscode.ExtensionContext) {
  const previewMetadataCmd = previewMetadata();
=======
import { PluginManager } from './framework/pluginManager';
import { Logger } from './logger/Logger';

export function activate(context: vscode.ExtensionContext) {
  // Initialize shared output channel
  Logger.initializeOutputChannel('Metadata Preview');

  const logger = new Logger('Extension');
  logger.info('Activating Salesforce Metadata Previewer extension');

  // Load all plugins
  const pluginManager = new PluginManager();
  pluginManager.loadPlugins();

  logger.info(`Loaded ${pluginManager.getPlugins().length} plugin(s)`);
  console.log(`Loaded ${pluginManager.getPlugins().length} plugin(s)`);

  // Register command with pluginManager
  const previewMetadataCmd = previewMetadata(pluginManager);
>>>>>>> Stashed changes
  context.subscriptions.push(previewMetadataCmd);

  logger.info('Extension activation complete');
}

export function deactivate() {
  Logger.disposeOutputChannel();
}
