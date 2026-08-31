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
 * Every returned path is confined to the workspace root and normalized. A directory
 * is dropped when it is absolute, when its resolved path escapes the root (a
 * whole-prefix compare that catches `..` and, on Windows, mixed-separator escapes
 * without depending on `path.sep` for the raw input), or when its real
 * (symlink-resolved) location escapes the root. Lexical confinement alone is not
 * enough: `path.join` / `path.resolve` are purely lexical, so an in-tree symlink
 * (e.g. `evil -> /etc` declared as `{ "path": "evil" }`) would otherwise let the
 * deploy and the file-watcher reach arbitrary files outside the project and send
 * them to whichever org the user is authenticated against. The real-path check
 * resolves only the DECLARED package-directory path itself (not a symlink nested
 * beneath an otherwise-legitimate package dir), and is applied only once a directory
 * exists on disk; a declared-but-missing directory keeps only its lexical guarantee
 * (its existence is enforced later in {@link VSCodeProjectFiles.getSourcePaths}).
 *
 * Falls back to `[DEFAULT_PROJECT_SOURCE]` when the file is missing, unreadable,
 * not valid JSON, declares no package directories, or every declared directory is
 * rejected, preserving the original behavior for a conventional single-package
 * project. When supplied, `warn` receives a human-readable line for each
 * recoverable problem (parse failure, rejected path) so a real misconfiguration is
 * diagnosable in the output channel instead of silently degrading to the default.
 * `onUnparseableConfig` (when supplied) fires only when the file is present but
 * unusable (a typo mid-edit, invalid JSON, a non-array `packageDirectories`, or an
 * unreadable file) — NOT when it is simply missing — so a host can escalate that
 * specific case to a visible warning while leaving a conventional single-package
 * project quiet.
 */
export function getPackageDirectories(
  workspaceRoot: string,
  warn?: (message: string) => void,
  onUnparseableConfig?: () => void
): string[] {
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
    // A present-but-unparseable file is a real misconfiguration that strands the
    // user's source on the default; a genuinely missing file is the expected
    // single-package fallback, so only escalate the former to the host.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      onUnparseableConfig?.();
    }
    return [DEFAULT_PROJECT_SOURCE];
  }

  const lexicalRoot = path.resolve(workspaceRoot);
  let realRoot: string | undefined;
  try {
    realRoot = fs.realpathSync(workspaceRoot);
  } catch {
    // The workspace root itself is not resolvable (should not happen for an open
    // folder); skip the real-path check and rely on the lexical one below.
    realRoot = undefined;
  }

  // Whole-prefix containment that is correct at a filesystem root. `path.resolve`
  // keeps the trailing separator for a root (`/`, `C:\`), so a naive
  // `child.startsWith(root + path.sep)` would build `//` / `C:\\` and reject every
  // child; strip a trailing separator before appending one.
  const isInside = (child: string, root: string): boolean => {
    if (child === root) return true;
    const base = root.endsWith(path.sep) ? root : root + path.sep;
    return child.startsWith(base);
  };

  // Confine + normalize each declared dir; returns the normalized relative path to
  // keep (so the watcher glob and the deploy resolve to the same location and
  // `force-app` / `./force-app` de-duplicate), or null when the dir is rejected.
  const confine = (dir: string): string | null => {
    if (path.isAbsolute(dir)) {
      warn?.(`Ignoring absolute packageDirectories path (must be relative to the project root): ${dir}`);
      return null;
    }
    // Lexical containment: a whole-prefix compare on the resolved path catches
    // `..` escapes and (on Windows) mixed-separator escapes without depending on
    // path.sep semantics for the raw input.
    const resolved = path.resolve(lexicalRoot, dir);
    if (!isInside(resolved, lexicalRoot)) {
      warn?.(`Ignoring packageDirectories path that escapes the project root: ${dir}`);
      return null;
    }
    // Real-path containment: an in-tree symlink whose target escapes the root
    // passes the lexical check. Only checkable once the dir exists on disk; a
    // declared-but-missing dir (ENOENT) keeps its lexical guarantee (existence is
    // enforced later in getSourcePaths). Any other realpath error (e.g. EACCES,
    // ELOOP) is treated as rejected rather than fail-open.
    if (realRoot !== undefined) {
      let realDir: string;
      try {
        realDir = fs.realpathSync(resolved);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          return path.relative(lexicalRoot, resolved) || '.';
        }
        warn?.(`Ignoring packageDirectories path that could not be resolved: ${dir}. ${String(error)}`);
        return null;
      }
      if (!isInside(realDir, realRoot)) {
        warn?.(
          `Ignoring packageDirectories path whose real location escapes the project root (possible symlink): ${dir}`
        );
        return null;
      }
    }
    // Normalize to a root-relative path so `foo/../bar` and `./force-app` collapse
    // to the same string both consumers (watcher glob + deploy) can rely on.
    return path.relative(lexicalRoot, resolved) || '.';
  };

  const safe = dirs.map(confine).filter((d): d is string => d !== null);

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
 *   A cross-directory collision is logged (when a logger is supplied) so a silently
 *   dropped definition is diagnosable.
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
          const name = file.replace('.permissionset-meta.xml', '');
          // Same-named permission set in more than one package directory: the name
          // set silently keeps one. That matches the deploy's own last-wins, but if
          // the two definitions differ, one is dropped without trace — surface it so
          // the user can diagnose why an assignment reflects the "wrong" permset.
          if (names.has(name)) {
            this.logger?.warn(
              `Permission set "${name}" is declared in more than one package directory; ` +
                'only one definition is applied (the deploy resolves this last-wins).'
            );
          }
          names.add(name);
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
