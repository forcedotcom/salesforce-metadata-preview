import * as vscode from 'vscode';
import { previewMetadata } from './commands/previewMetadata';
import { PluginManager } from './framework/pluginManager';

export function activate(context: vscode.ExtensionContext) {
  // Load all plugins
  const pluginManager = new PluginManager();
  pluginManager.loadPlugins();

  console.log(`Loaded ${pluginManager.getPlugins().length} plugin(s)`);

  // Register command with pluginManager
  const previewMetadataCmd = previewMetadata(pluginManager);
  context.subscriptions.push(previewMetadataCmd);
}

export function deactivate() {
  // Clean up any resources if needed when the extension is deactivated.
}
