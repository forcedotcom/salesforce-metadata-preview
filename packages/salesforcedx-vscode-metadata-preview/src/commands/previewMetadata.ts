import { AppPreviewService } from '../services/appPreviewService';
import * as vscode from 'vscode';

export const previewMetadata = () => {
  return vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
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

    await handleAppMetadataPreview(filePath);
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
