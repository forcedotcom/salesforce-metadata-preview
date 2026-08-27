import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { IProjectFiles, type ILogger } from '@salesforce/metadata-preview-core';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';

/**
 * Read the project's source roots from `sfdx-project.json` `packageDirectories`.
 * Returns the `path` of each declared package directory (relative to the project
 * root), de-duplicated, so a project that does not use the conventional
 * `force-app/main/default` layout (e.g. a multi-package repo) is resolved
 * correctly.
 *
 * Every returned path is confined to the workspace root: an absolute path, or one
 * that escapes the root via `..`, is dropped. `path.join(root, dir)` alone does
 * NOT confine `dir`, so without this a crafted or mistyped `sfdx-project.json`
 * (e.g. `{ "path": "../../secrets" }`) could point the deploy and the file-watcher
 * at arbitrary files outside the project, deploying them to whichever org the user
 * is authenticated against.
 *
 * Falls back to `[DEFAULT_PROJECT_SOURCE]` when the file is missing, unreadable,
 * not valid JSON, declares no package directories, or every declared directory is
 * rejected, preserving the original behavior for a conventional single-package
 * project. When supplied, `warn` receives a human-readable line for each
 * recoverable problem (parse failure, rejected path) so a real misconfiguration is
 * diagnosable in the output channel instead of silently degrading to the default.
 */
export function getPackageDirectories(workspaceRoot: string, warn?: (message: string) => void): string[] {
  let dirs: string[];
  try {
    const raw = fs.readFileSync(path.join(workspaceRoot, 'sfdx-project.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { packageDirectories?: Array<{ path?: string }> };
    // A non-array packageDirectories (e.g. a string) makes `.map` throw, which the
    // catch turns into the documented fallback.
    dirs = (parsed.packageDirectories ?? [])
      .map(d => d.path)
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  } catch (error) {
    // Missing / unreadable / invalid sfdx-project.json, or a non-array
    // packageDirectories. Report it: a typo in a real multi-package project would
    // otherwise silently deploy only the default and be hard to debug.
    warn?.(
      `Could not read packageDirectories from sfdx-project.json; using ${DEFAULT_PROJECT_SOURCE}. ${String(error)}`
    );
    return [DEFAULT_PROJECT_SOURCE];
  }

  const safe = dirs.filter(dir => {
    if (path.isAbsolute(dir)) {
      warn?.(`Ignoring absolute packageDirectories path (must be relative to the project root): ${dir}`);
      return false;
    }
    const rel = path.relative(workspaceRoot, path.resolve(workspaceRoot, dir));
    if (rel === '..' || rel.startsWith(`..${path.sep}`)) {
      warn?.(`Ignoring packageDirectories path that escapes the project root: ${dir}`);
      return false;
    }
    return true;
  });

  // De-duplicate: a project that lists the same directory twice would otherwise
  // register duplicate watchers and fire markDirty()/deleteAll() more than once.
  const unique = [...new Set(safe)];
  return unique.length > 0 ? unique : [DEFAULT_PROJECT_SOURCE];
}

/**
 * VS Code host implementation of {@link IProjectFiles}.
 * - `getSourcePaths()` returns one `fsPaths` entry per package directory declared
 *   in `sfdx-project.json` (absolute paths under the active workspace folder —
 *   {@link getPackageDirectories} confines every entry to the workspace root), so
 *   multi-package projects and non-`force-app` layouts deploy correctly. Only
 *   directories that exist on disk are returned.
 * - `listPermissionSets()` reads `<sourceRoot>/permissionsets/` across every
 *   package directory and returns the names without the `.permissionset-meta.xml`
 *   suffix (replicates the behavior of the deleted runtime `permissionSetScanner.ts`).
 *   Names are de-duplicated across directories; if two package dirs contain a
 *   permission set with the same name only one name is reported, which matches the
 *   deploy step's own last-wins resolution when the same component appears twice.
 */
export class VSCodeProjectFiles implements IProjectFiles {
  /**
   * @param logger optional logger; when supplied, recoverable
   *   `sfdx-project.json` problems (parse failure, rejected package-directory
   *   path) are reported to it during {@link getSourcePaths} so a real
   *   misconfiguration is visible in the output channel.
   */
  constructor(private readonly logger?: ILogger) {}

  async getSourcePaths(): Promise<{ fsPaths: string[] }> {
    const roots = this.resolveSourceRoots(msg => this.logger?.warn(msg));
    // Skip declared-but-missing package directories so one absent path doesn't
    // fail the whole deploy; if none exist, return the resolved roots unchanged so
    // the deploy fails loudly rather than silently deploying nothing. SDR resolves
    // paths in order and throws `<path>: File or folder not found` naming the first
    // missing root, so the error still points at a real offending path.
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

  /**
   * Absolute path of each package directory under the active workspace folder.
   * `warn` (when supplied) is threaded into {@link getPackageDirectories} so
   * recoverable config problems are reported by the single caller that logs
   * ({@link getSourcePaths}); {@link listPermissionSets} calls it without `warn`
   * to avoid double-logging the same problem within one preview.
   */
  private resolveSourceRoots(warn?: (message: string) => void): string[] {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      throw new Error('No workspace folder open');
    }
    const root = folder.uri.fsPath;
    return getPackageDirectories(root, warn).map(dir => path.join(root, dir));
  }
}
