import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { IProjectFiles } from '@salesforce/metadata-preview-core';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';

/**
 * Read the project's source roots from `sfdx-project.json` `packageDirectories`.
 * Returns the `path` of each declared package directory (relative to the project
 * root), so a project that does not use the conventional `force-app/main/default`
 * layout (e.g. a multi-package repo) is still resolved correctly.
 *
 * Falls back to `[DEFAULT_PROJECT_SOURCE]` when the file is missing, unreadable,
 * not valid JSON, or declares no package directories, preserving the original
 * behavior for a conventional single-package project.
 */
export function getPackageDirectories(workspaceRoot: string): string[] {
  try {
    const raw = fs.readFileSync(path.join(workspaceRoot, 'sfdx-project.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { packageDirectories?: Array<{ path?: string }> };
    const dirs = (parsed.packageDirectories ?? [])
      .map(d => d.path)
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (dirs.length > 0) {
      return dirs;
    }
  } catch {
    // Missing / unreadable / invalid sfdx-project.json, or no packageDirectories:
    // fall back to the conventional default below.
  }
  return [DEFAULT_PROJECT_SOURCE];
}

/**
 * VS Code host implementation of {@link IProjectFiles}.
 * - `getSourcePaths()` returns one `fsPaths` entry per package directory declared
 *   in `sfdx-project.json` (absolute paths under the active workspace folder), so
 *   multi-package projects and non-`force-app` layouts deploy correctly. Only
 *   directories that exist on disk are returned.
 * - `listPermissionSets()` reads `<sourceRoot>/permissionsets/` across every
 *   package directory and returns the names without the `.permissionset-meta.xml`
 *   suffix (replicates the behavior of the deleted runtime `permissionSetScanner.ts`).
 */
export class VSCodeProjectFiles implements IProjectFiles {
  async getSourcePaths(): Promise<{ fsPaths: string[] }> {
    const roots = this.resolveSourceRoots();
    // Skip declared-but-missing package directories so one absent path doesn't
    // fail the whole deploy; if none exist, return the resolved roots unchanged
    // so the deploy surfaces the original "File or folder not found" rather than
    // silently deploying nothing.
    const existing = roots.filter(root => fs.existsSync(root));
    return { fsPaths: existing.length > 0 ? existing : roots };
  }

  async listPermissionSets(): Promise<string[]> {
    const names = new Set<string>();
    for (const root of this.resolveSourceRoots()) {
      const permsetPath = path.join(root, 'permissionsets');
      if (!fs.existsSync(permsetPath)) continue;
      for (const file of fs.readdirSync(permsetPath)) {
        if (file.endsWith('.permissionset-meta.xml')) {
          names.add(file.replace('.permissionset-meta.xml', ''));
        }
      }
    }
    return [...names];
  }

  async readFile(filePath: string): Promise<string> {
    return fs.promises.readFile(filePath, 'utf-8');
  }

  /** Absolute path of each package directory under the active workspace folder. */
  private resolveSourceRoots(): string[] {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      throw new Error('No workspace folder open');
    }
    const root = folder.uri.fsPath;
    return getPackageDirectories(root).map(dir => path.join(root, dir));
  }
}
