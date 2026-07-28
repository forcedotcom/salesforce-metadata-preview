import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { IProjectFiles } from '@salesforce/metadata-preview-core';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';

/**
 * VS Code host implementation of {@link IProjectFiles}.
 * - `getSourcePaths()` returns a one-element `{ fsPaths }` array pointing at
 *   `force-app/main/default` under the active workspace folder.
 * - `listPermissionSets()` reads `<sourcePath>/permissionsets/` and returns
 *   the names without the `.permissionset-meta.xml` suffix (replicates the
 *   behavior of the deleted runtime `permissionSetScanner.ts`).
 */
export class VSCodeProjectFiles implements IProjectFiles {
  async getSourcePaths(): Promise<{ fsPaths: string[] }> {
    return { fsPaths: [this.resolveSourceRoot()] };
  }

  async listPermissionSets(): Promise<string[]> {
    const permsetPath = path.join(this.resolveSourceRoot(), 'permissionsets');
    if (!fs.existsSync(permsetPath)) return [];
    return fs
      .readdirSync(permsetPath)
      .filter(f => f.endsWith('.permissionset-meta.xml'))
      .map(f => f.replace('.permissionset-meta.xml', ''));
  }

  async readFile(filePath: string): Promise<string> {
    return fs.promises.readFile(filePath, 'utf-8');
  }

  private resolveSourceRoot(): string {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      throw new Error('No workspace folder open');
    }
    return path.join(folder.uri.fsPath, DEFAULT_PROJECT_SOURCE);
  }
}
