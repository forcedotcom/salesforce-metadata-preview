import * as vscode from 'vscode';
import { UIService } from '@salesforce/salesforcedx-preview-core';

/**
 * VS Code implementation of UIService
 * Uses VS Code APIs to show messages and progress indicators
 */
export class VSCodeUIService implements UIService {
  showError(message: string): void {
    vscode.window.showErrorMessage(message);
  }

  showWarning(message: string): void {
    vscode.window.showWarningMessage(message);
  }

  showInfo(message: string): void {
    vscode.window.showInformationMessage(message);
  }

  async withProgress<T>(title: string, task: () => Promise<T>): Promise<T> {
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title,
        cancellable: false
      },
      async () => {
        return await task();
      }
    );
  }
}
