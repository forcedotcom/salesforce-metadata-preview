import * as vscode from 'vscode';
import { previewMetadata } from './commands/previewMetadata';

export function activate(context: vscode.ExtensionContext) {
  const previewMetadataCmd = previewMetadata();
  context.subscriptions.push(previewMetadataCmd);
}

export function deactivate() {
  // Clean up any resources if needed when the extension is deactivated.
}
