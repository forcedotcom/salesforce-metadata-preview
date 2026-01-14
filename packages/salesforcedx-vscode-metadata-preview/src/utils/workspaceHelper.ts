import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';

/**
 * Helper class for workspace-related operations
 */
export class WorkspaceHelper {
  /**
   * Gets the active file path from URI or active editor
   * @param uri - Optional URI from command invocation
   * @returns File path or undefined if no file is active
   */
  static getActiveFilePath(uri?: vscode.Uri): string | undefined {
    if (uri) {
      return uri.fsPath;
    }

    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor) {
      return activeEditor.document.uri.fsPath;
    }

    return undefined;
  }

  /**
   * Gets the workspace root folder path
   * @returns Workspace root path or undefined if no workspace is open
   */
  static getWorkspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /**
   * Gets the project source path (force-app/main/default)
   * @returns Object containing the path and whether it exists
   */
  static getProjectSourcePath(): { path: string; exists: boolean } | undefined {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) {
      return undefined;
    }

    const projectSourcePath = path.join(workspaceRoot, DEFAULT_PROJECT_SOURCE);
    return {
      path: projectSourcePath,
      exists: fs.existsSync(projectSourcePath)
    };
  }
}
