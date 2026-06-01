import * as vscode from 'vscode';
import { IUIService } from '@salesforce/metadata-preview-core';

/**
 * VS Code implementation of {@link IUIService}.
 * Uses VS Code APIs to show messages and progress indicators.
 */
export class VSCodeUIService implements IUIService {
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
        try {
          return await task();
        } catch (error) {
          // Re-throw the error to ensure it propagates up the call stack
          // The progress notification will close when this async function completes (either success or error)
          throw error;
        }
      }
    );
  }
}
