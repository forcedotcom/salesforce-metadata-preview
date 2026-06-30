import * as vscode from 'vscode';
import { IUIService } from '@salesforce/metadata-preview-core';
import { PreviewLoadingPanel } from '../webview/previewLoadingPanel';

/**
 * VS Code implementation of {@link IUIService}.
 * Uses VS Code APIs to show messages and progress indicators.
 */
export class VSCodeUIService implements IUIService {
  private panel?: PreviewLoadingPanel;

  /**
   * Attach (or detach with `undefined`) the loading panel that `reportStage`
   * forwards to. Set before `engine.preview()` and cleared after the panel is
   * disposed so stale references don't leak.
   */
  setPanel(panel: PreviewLoadingPanel | undefined): void {
    this.panel = panel;
  }

  /**
   * Forward a dynamic stage to the loading panel's "Stage N of M" stepper.
   * A graceful no-op when no panel is attached (e.g. a stage fires before
   * `setPanel`, or after disposal).
   */
  reportStage(stage: { index: number; total: number; label: string }): void {
    this.panel?.updateStage(stage.index, stage.total, stage.label);
  }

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
