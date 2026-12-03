import { randomBytes } from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import type { IProjectFiles, ILogger, ProjectFileStat } from '@salesforce/metadata-preview-core';
import { DEFAULT_PROJECT_SOURCE } from '../constants/constants';
import { SEED_PLAN_DIR } from '../seedPlanPath';

/** One fold rule for every path compare: case-insensitive on win32 and darwin, exact elsewhere. */
const foldCase = (p: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p;

/**
 * True when `file` is `root` or lies under it. Uses `path.relative`, so it is correct for
 * trailing or mixed separators, a filesystem root, and prefix-sharing siblings
 * (`/proj` vs `/proj-other`). Case is folded on win32 and darwin, never elsewhere.
 * `pathApi` defaults to the host's `path`; tests pass `path.win32` or `path.posix`.
 */
export const isPathInside = (
  root: string,
  file: string,
  platform: NodeJS.Platform = process.platform,
  pathApi: path.PlatformPath = path
): boolean => {
  const rel = pathApi.relative(foldCase(root, platform), foldCase(file, platform));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel));
};

/**
 * THE project root: the first opened workspace folder, which is where
 * `sfdx-project.json` is read from. Never above the workspace. Undefined with
 * no folder open. Everything (source roots, watcher, seed plan) uses this.
 */
export function getProjectRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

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
 * Falls back to the confined `DEFAULT_PROJECT_SOURCE` when the file is missing,
 * unreadable, not valid JSON, declares no package directories, or every declared
 * directory is rejected, preserving the conventional single-package behavior. The
 * default is confined like any declared dir, so a default that is itself a symlink
 * escaping the root yields `[]` (the deploy then fails loudly) rather than the symlink
 * target; and if the workspace root itself can't be realpath-resolved, resolution fails
 * closed to `[DEFAULT_PROJECT_SOURCE]`. When supplied, `warn` receives a line for each
 * recoverable problem (parse failure, rejected path). `onUnparseableConfig` (when
 * supplied) fires only for a present-but-unusable file (typo, invalid JSON, non-array
 * `packageDirectories`, unreadable), NOT a missing one, and receives the stringified
 * error reason so a host can name the cause in a visible warning.
 */
export function getPackageDirectories(
  workspaceRoot: string,
  warn?: (message: string) => void,
  onUnparseableConfig?: (reason: string) => void
): string[] {
  const lexicalRoot = path.resolve(workspaceRoot);

  // Resolve the root's real path up front. If even the root can't be realpath-resolved,
  // we can't verify a declared dir's real target stays inside it, so fail closed: drop
  // every declared dir and return the known-safe default (mirrors confine()'s per-dir
  // non-ENOENT reject below). The default is returned unconfined here only because the
  // realpath needed to confine it is what just failed.
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(workspaceRoot);
  } catch {
    warn?.(`Could not resolve workspace root ${workspaceRoot}; falling back to ${DEFAULT_PROJECT_SOURCE}.`);
    return [DEFAULT_PROJECT_SOURCE];
  }

  // Path-aware containment (`path.relative`, case-insensitive on Windows, correct at a
  // filesystem root and for trailing or mixed separators); see `isPathInside`.
  const isInside = (child: string, root: string): boolean => isPathInside(root, child);

  // Root-relative path with POSIX (`/`) separators. `path.relative` yields the
  // native separator (`\` on Windows), but both consumers need forward slashes:
  // the deploy's `path.join` re-splits on either separator, but the file-watcher
  // builds a `vscode.RelativePattern` glob where VS Code treats `\` as an escape,
  // not a separator, so a multi-segment dir like `packages/core` would come back
  // as `packages\core` and the glob would never match. Normalizing to `/` here
  // keeps a multi-segment package dir watched on Windows (a single-segment dir has
  // no separator, so this is a no-op for the common case).
  const toRootRelative = (resolved: string): string =>
    (path.relative(lexicalRoot, resolved) || '.').split(path.sep).join('/');

  // Confine + normalize each declared dir; returns the normalized relative path to
  // keep (so the watcher glob and the deploy resolve to the same location and
  // `force-app` / `./force-app` de-duplicate), or null when the dir is rejected.
  const confine = (dir: string): string | null => {
    if (path.isAbsolute(dir)) {
      warn?.(`Ignoring absolute packageDirectories path (must be relative to the project root): ${dir}`);
      return null;
    }
    // Lexical containment: a path-aware check on the resolved path catches
    // `..` escapes and (on Windows) mixed-separator escapes.
    const resolved = path.resolve(lexicalRoot, dir);
    if (!isInside(resolved, lexicalRoot)) {
      warn?.(`Ignoring packageDirectories path that escapes the project root: ${dir}`);
      return null;
    }
    // Real-path containment: an in-tree symlink whose target escapes the root
    // passes the lexical check. Only checkable once the dir exists on disk; a
    // declared-but-missing dir (ENOENT) keeps its lexical guarantee (existence is
    // enforced later in getSourcePaths). Any other realpath error (e.g. EACCES,
    // ELOOP) is rejected rather than fail-open. realRoot is always defined here
    // (a root that fails realpath resolution failed closed above).
    let realDir: string;
    try {
      realDir = fs.realpathSync(resolved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return toRootRelative(resolved);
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
    // Normalize to a root-relative path so `foo/../bar` and `./force-app` collapse
    // to the same string both consumers (watcher glob + deploy) can rely on.
    return toRootRelative(resolved);
  };

  // Confine the fallback default too, so a default source dir that is itself a symlink
  // escaping the root is not deployed/watched. On failure return [] and let getSourcePaths
  // surface the empty-roots case loudly; a merely missing default still normalizes back.
  const fallback = (): string[] => {
    const confined = confine(DEFAULT_PROJECT_SOURCE);
    return confined !== null ? [confined] : [];
  };

  let dirs: string[];
  try {
    const raw = fs.readFileSync(path.join(workspaceRoot, 'sfdx-project.json'), 'utf-8');
    // Trim before parsing: a leading UTF-8 BOM (common from Windows editors) makes a
    // bare JSON.parse throw, but the Salesforce CLI tolerates it (@salesforce/core
    // trims first), so an un-trimmed parse would reject a file the deploy reads fine.
    const parsed = JSON.parse(raw.trim()) as { packageDirectories?: Array<{ path?: string }> };
    // Reject a non-object JSON root (`[]`, `42`, `"x"`, `true`) up front. Reading
    // `.packageDirectories` off an array/primitive yields `undefined` WITHOUT throwing,
    // which would silently fall back to the default and skip the catch below, so the
    // `onUnparseableConfig` escalation never fires for a present-but-unusable file, the
    // exact case it exists to catch. Throwing routes every non-object root through the
    // same warn + onUnparseableConfig + fallback path as invalid JSON. (`null` already
    // throws on the property access, but is caught here for completeness.)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('sfdx-project.json root is not a JSON object');
    }
    // Reject a present-but-non-array `packageDirectories`. A string/object throws in
    // `.map` (caught below), but a JSON `null` is folded into `[]` by `?? []` and would
    // silently default with no warn/escalation; an absent key stays the quiet fallback.
    if (parsed.packageDirectories !== undefined && !Array.isArray(parsed.packageDirectories)) {
      throw new Error('sfdx-project.json packageDirectories is not an array');
    }
    // Keep only string paths, trimmed. A nullish element (a stray `null`), a non-string
    // `path` (number/object: `d?.path?.trim()` would call `.trim` on a non-string and
    // throw, taking every valid sibling down with it), or a pathless `{}` is dropped
    // per-entry. Trimming lets a hand-edited " force-app" resolve to the real dir, not a
    // dead, un-watchable path.
    dirs = (parsed.packageDirectories ?? [])
      .map(d => (typeof d?.path === 'string' ? d.path.trim() : undefined))
      .filter((p): p is string => typeof p === 'string' && p.length > 0);
  } catch (error) {
    // Missing / unreadable / invalid sfdx-project.json, or a non-array
    // packageDirectories. Report it: a typo in a real multi-package project would
    // otherwise silently deploy only the default and be hard to debug.
    warn?.(
      `Could not read packageDirectories from sfdx-project.json; using ${DEFAULT_PROJECT_SOURCE}. ${String(error)}`
    );
    // A present-but-unparseable file is a real misconfiguration that strands the user's
    // source on the default; a genuinely missing file is the expected single-package
    // fallback, so only escalate the former, passing the stringified reason so the host
    // toast can name the cause without the user opening the output channel.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      onUnparseableConfig?.(String(error));
    }
    return fallback();
  }

  const safe = dirs.map(confine).filter((d): d is string => d !== null);

  // De-duplicate: a project that lists the same directory twice would otherwise
  // register duplicate watchers and fire markDirty()/deleteAll() more than once.
  // Exact-string only: entries are already normalized to root-relative POSIX, so
  // `./force-app` and `force-app/../force-app` collapse, but a nested dir or a
  // case-variant on a case-insensitive FS is not detected and still double-registers.
  const unique = [...new Set(safe)];
  return unique.length > 0 ? unique : fallback();
}

/** Directories read in parallel per batch by {@link VSCodeProjectFiles.listFiles}. */
const LIST_FILES_CONCURRENCY = 8;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * Open flags for the temp file: create new (like `wx`) and never follow a symlink at the final
 * path. `O_NOFOLLOW` is undefined on Windows (and absent from test fs mocks): plain `wx` there,
 * and the re-verify before the rename is the only guard.
 */
const tempFileFlags = (): string | number => {
  const noFollow = fs.constants?.O_NOFOLLOW;
  return noFollow === undefined ? 'wx' : fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow;
};
/** Rename tries in all; the wait before each retry doubles from the base delay (50, 100, 200, 400 ms). */
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 50;
/** Rename errors worth a retry (Windows locks; AV scanners and indexers often show as EACCES). */
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Test seams: platform drives case folding; sleep is the rename-retry delay. */
export type VSCodeProjectFilesOptions = {
  platform?: NodeJS.Platform;
  /** Force dir 0o700 / file 0o600 on writes. Default true; false leaves the modes to the umask. */
  forceModes?: boolean;
  sleep?: (ms: number) => Promise<void>;
};

/** Entries `listFiles` never lists: dependencies, tool caches, VCS data and static resources (vendored bundles, never usage signals). */
const LIST_FILES_SKIPPED = new Set(['node_modules', '.git', '.sfdx', '.sf', 'staticresources']);

/** Object definition files; the seed scan ranks the same names first when a tree is over its file cap. */
const OBJECT_FILE_RE = /\.(?:object-meta\.xml|field-meta\.xml|object)$/;

/**
 * VS Code host implementation of {@link IProjectFiles}.
 * - `getSourcePaths()` returns one `fsPaths` entry per package directory declared
 *   in `sfdx-project.json` (absolute paths under the active workspace folder;
 *   {@link getPackageDirectories} confines every entry to the workspace root), so
 *   multi-package projects and non-`force-app` layouts deploy correctly. Only
 *   directories that exist on disk are returned, except when none exist: then the
 *   resolved roots are returned unchanged (non-existent included) so the deploy fails
 *   loudly on a real path rather than silently deploying nothing.
 * - `listPermissionSets()` scans each package directory RECURSIVELY for
 *   `*.permissionset-meta.xml` and returns the names without that suffix. It must
 *   recurse because the metadata lives below the package root (conventionally
 *   `<packageDir>/main/default/permissionsets/`), so a shallow scan finds nothing for a
 *   standard project. This is a lightweight walk, NOT the deploy's resolution: unlike
 *   `ComponentSet.fromSource` (SDR) it does not honor `.forceignore` or follow symlinked
 *   dirs, and it prunes `node_modules` that SDR does not, so a forceignored permset is
 *   scanned but not deployed (assignment then fails loudly), while a permset behind a
 *   symlink or under `node_modules` is deployed but not scanned (silently unassigned);
 *   closing that gap means resolving from the deploy's `ComponentSet` in core. Names are
 *   de-duplicated last-wins (matching the deploy), and a collision is logged when a
 *   logger is supplied.
 */
export class VSCodeProjectFiles implements IProjectFiles {
  /**
   * @param logger optional logger; when supplied, recoverable
   *   `sfdx-project.json` problems (parse failure, rejected package-directory
   *   path) are reported to it during {@link getSourcePaths} so a real
   *   misconfiguration is visible in the output channel.
   */
  constructor(
    private readonly logger?: ILogger,
    options: VSCodeProjectFilesOptions = {}
  ) {
    this.platform = options.platform ?? process.platform;
    this.forceModes = options.forceModes ?? true;
    this.sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  }

  private readonly platform: NodeJS.Platform;
  private readonly forceModes: boolean;
  private readonly sleep: (ms: number) => Promise<void>;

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
      this.collectPermissionSetNames(root, names);
    }
    return [...names];
  }

  /**
   * Reads a file whose real path (symlinks resolved) is inside the workspace; throws otherwise.
   * With `options.maxBytes` the read is capped: the opened file must be a regular file of at most
   * `maxBytes`, and at most `maxBytes + 1` bytes are read, so a file that grows after the check
   * is still not read whole. Rejects when over the cap.
   */
  async readFile(filePath: string, options?: { maxBytes?: number }): Promise<string> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      throw new Error('No workspace folder open');
    }
    const [realRoot, realFile] = await Promise.all([
      fs.promises.realpath(folder.uri.fsPath),
      fs.promises.realpath(filePath)
    ]);
    if (!isPathInside(realRoot, realFile)) {
      throw new Error(`Refusing to read a file outside the workspace: ${filePath}`);
    }
    if (options?.maxBytes === undefined) return fs.promises.readFile(filePath, 'utf-8');
    return this.readCapped(realFile, options.maxBytes);
  }

  /** fstat the opened file, then read at most `maxBytes + 1` bytes of it; always closes the handle. */
  private async readCapped(realFile: string, maxBytes: number): Promise<string> {
    const handle = await fs.promises.open(realFile, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error(`Refusing to read a file that is not a regular file: ${realFile}`);
      if (stat.size > maxBytes) throw new Error(`Refusing to read a file over ${maxBytes} bytes: ${realFile}`);
      const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (total > maxBytes) throw new Error(`Refusing to read a file over ${maxBytes} bytes: ${realFile}`);
      return buffer.toString('utf-8', 0, total);
    } finally {
      await handle.close();
    }
  }

  /** lstat (does not follow a final symlink); undefined when the path does not exist. */
  async statPath(filePath: string): Promise<ProjectFileStat | undefined> {
    try {
      const s = await fs.promises.lstat(filePath);
      return { isFile: s.isFile(), isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink(), size: s.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async realPath(filePath: string): Promise<string> {
    return fs.promises.realpath(filePath);
  }

  isPathInside(root: string, file: string): boolean {
    return isPathInside(root, file);
  }

  /**
   * Every file under the package roots (recursive, files only). `node_modules`, `.git`,
   * `.sfdx`, `.sf`, `staticresources` and `*.min.js` are skipped. Symlinks are followed only when their real path stays inside
   * the workspace root, and a visited-realpath set stops loops. Unreadable
   * directories are skipped (a failure other than ENOENT is logged). The walk goes level by
   * level: the directories of a level are read in batches of {@link LIST_FILES_CONCURRENCY}
   * in parallel, and each batch is applied in order, so the output and the loop guard do not
   * depend on I/O timing. No further batch is read once `limit` is reached. A directory
   * whose real path was already visited is not read again.
   *
   * Traversal order: breadth first, but object folders go first. Roots in the order given, then each
   * level's directories in discovery order; entries of a directory are sorted by name. Directories
   * named `objects`, their child folders and those folders' `fields` subfolders are walked to the
   * end before any other pending directory, so object and field files survive a cap. Only object files
   * (`.object-meta.xml`, `.field-meta.xml`, `.object`) are listed from those folders right away; any other
   * file there is listed after everything else, the same rule the seed scan ranks by. When `limit`
   * is given, the walk stops once `limit` files are collected, and the result is the first `limit`
   * files in that order.
   */
  async listFiles(roots: string[], limit = Infinity): Promise<string[]> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    let realRoot: string | undefined;
    try {
      realRoot = folder ? await fs.promises.realpath(folder.uri.fsPath) : undefined;
    } catch (error) {
      this.logger?.warn(`listFiles: could not resolve the workspace root, listing nothing. ${String(error)}`);
      realRoot = undefined;
    }
    const out: string[] = [];
    const visited = new Set<string>();
    const inside = (p: string): boolean => !!realRoot && isPathInside(realRoot, p);
    type Listing = { real: string; entries: Array<{ full: string; isDir: boolean }> };
    // Real path plus the usable entries of one directory (symlinks resolved and confined); undefined when unreadable.
    const read = async (dir: string): Promise<Listing | undefined> => {
      let real: string;
      let dirents: fs.Dirent[];
      try {
        real = await fs.promises.realpath(dir);
        if (!inside(real) || visited.has(real)) return undefined;
        dirents = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          this.logger?.warn(`listFiles: skipping unreadable directory ${dir}. ${String(error)}`);
        }
        return undefined;
      }
      const entries: Listing['entries'] = [];
      // Sorted by name: readdir order is OS- and FS-dependent, and the order decides which files survive a cap.
      for (const entry of [...dirents].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        if (LIST_FILES_SKIPPED.has(entry.name) || entry.name.endsWith('.min.js')) continue;
        const full = path.join(dir, entry.name);
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try {
            const st = await fs.promises.stat(full);
            const target = await fs.promises.realpath(full);
            if (!inside(target)) continue;
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch {
            continue;
          }
        }
        if (isDir || isFile) entries.push({ full, isDir });
      }
      return { real, entries };
    };
    // Depth below an `objects` folder: 0 = objects, 1 = an object folder, 2 = its `fields`. Undefined elsewhere.
    type Pending = { dir: string; objDepth?: number };
    const childDepth = (name: string, parent?: number): number | undefined =>
      name === 'objects' ? 0 : parent === 0 ? 1 : parent === 1 && name === 'fields' ? 2 : undefined;
    const deferred: string[] = [];
    let objectLevel: Pending[] = [];
    let otherLevel: Pending[] = roots.map(dir => ({ dir }));
    while ((objectLevel.length > 0 || otherLevel.length > 0) && out.length < limit) {
      const fromObjects = objectLevel.length > 0;
      const level = fromObjects ? objectLevel : otherLevel;
      const nextObjects: Pending[] = [];
      const nextOthers: Pending[] = [];
      for (let i = 0; i < level.length && out.length < limit; i += LIST_FILES_CONCURRENCY) {
        const batch = level.slice(i, i + LIST_FILES_CONCURRENCY);
        const listings = await Promise.all(batch.map(p => read(p.dir)));
        listings.forEach((listing, j) => {
          if (!listing || visited.has(listing.real)) return;
          visited.add(listing.real);
          for (const { full, isDir } of listing.entries) {
            if (isDir) {
              const objDepth = childDepth(path.basename(full), batch[j].objDepth);
              (objDepth === undefined ? nextOthers : nextObjects).push({ dir: full, objDepth });
            } else if (out.length < limit) {
              if (batch[j].objDepth !== undefined && !OBJECT_FILE_RE.test(full)) deferred.push(full);
              else out.push(full);
            }
          }
        });
      }
      objectLevel = nextObjects;
      otherLevel = fromObjects ? [...otherLevel, ...nextOthers] : nextOthers;
    }
    for (const f of deferred) if (out.length < limit) out.push(f);
    return out;
  }

  /** Folder under the project root that holds the seed plan files. */
  readonly seedPlanDir = SEED_PLAN_DIR;

  /** The project root (see {@link getProjectRoot}); `.seed-plan/` goes here. */
  async getProjectRoot(): Promise<string | undefined> {
    return getProjectRoot();
  }

  /**
   * Atomic write (temp file + rename) that creates missing parent folders.
   *
   * Least privilege: the target must lie inside the project root (the first workspace
   * folder, see {@link getProjectRoot}; lexically AND after symlink resolution); the
   * parent dir is never a symlink; a symlink or non-regular file at the final path is
   * never overwritten; missing folders are created one level at a time below the root
   * (never recursive, so nothing outside the root is created), 0o700, and files 0o600
   * (unless `forceModes` is false). The parent is re-verified after the temp write and
   * right before the rename; if it was swapped for a symlink in between, the temp file is
   * removed and the write rejects (the temp is opened with `O_NOFOLLOW` where the OS has
   * it). With `exclusive` the file is created with `wx` (no temp, no rename) and an
   * existing file rejects with EEXIST. Refusals throw and log a warning (no file contents).
   *
   * This replaces ANY regular file under the project root. The "only overwrite a file we
   * generated" guard is not here: callers (the seed plan writer in core) own it.
   */
  async writeFile(filePath: string, content: string, options?: { exclusive?: boolean }): Promise<void> {
    const target = path.resolve(filePath);
    const dir = path.dirname(target);
    const root = await this.findWorkspaceRoot(target);
    if (!root) this.refuse('lexical-containment', target, 'is outside the workspace');
    const realRoot = await this.realRootOf(root, target);
    const dirMode = this.forceModes ? DIR_MODE : undefined;
    const fileMode = this.forceModes ? FILE_MODE : undefined;

    await this.assertAncestorInside(dir, realRoot, target);
    await this.mkdirBelow(root, dir, dirMode);
    await this.verifyDir(dir, root, realRoot, target, 'parent-dir');

    if (options?.exclusive) {
      // `wx` fails with EEXIST on any existing entry, symlinks included.
      await fs.promises.writeFile(target, content, { encoding: 'utf-8', flag: 'wx', mode: fileMode });
      return;
    }
    const temp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      await fs.promises.writeFile(temp, content, { encoding: 'utf-8', flag: tempFileFlags(), mode: fileMode });
      // Never follow or replace a symlink (or directory) at the final path.
      const existing = await this.lstatOrUndefined(target);
      if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
        this.refuse('final-path-not-regular-file', target, 'exists and is not a regular file');
      }
      // Re-verify the parent after the temp write: a swap to a symlink fails here and the finally removes the temp.
      await this.verifyDir(dir, root, realRoot, target, 'parent-dir-before-rename');
      await this.renameWithRetry(temp, target);
    } finally {
      await fs.promises.rm(temp, { force: true });
    }
  }

  /**
   * Delete one seed plan file; the only delete the host offers. Refuses (throws and logs) unless the
   * target is a `.json` file directly inside a folder named `.seed-plan`, lies inside the project root
   * (lexically and after symlink resolution), the `.seed-plan` folder is a plain directory, and the
   * file itself is a regular file (a symlink or directory is never removed). A missing file or
   * folder is not an error. EPERM/EBUSY/EACCES (Windows locks, scanners) get one retry.
   */
  async deleteFile(filePath: string): Promise<void> {
    const target = path.resolve(filePath);
    const dir = path.dirname(target);
    if (!target.endsWith('.json') || path.basename(dir) !== SEED_PLAN_DIR) {
      this.refuse('not-a-plan-file', target, 'is not a .json file in a .seed-plan folder', 'delete');
    }
    const root = await this.findWorkspaceRoot(target);
    if (!root) this.refuse('lexical-containment', target, 'is outside the workspace', 'delete');
    const realRoot = await this.realRootOf(root, target, 'delete');
    await this.assertAncestorInside(dir, realRoot, target, 'delete');
    if (!(await this.lstatOrUndefined(dir))) return;
    await this.verifyDir(dir, root, realRoot, target, 'parent-dir', 'delete');
    const existing = await this.lstatOrUndefined(target);
    if (!existing) return;
    if (existing.isSymbolicLink() || !existing.isFile()) {
      this.refuse('final-path-not-regular-file', target, 'is not a regular file', 'delete');
    }
    await this.unlinkWithRetry(target);
  }

  /** Create the folders between `root` (exclusive) and `dir`, one level at a time, never recursive. */
  private async mkdirBelow(root: string, dir: string, mode: number | undefined): Promise<void> {
    const segments = dir.slice(root.length).split(/[\\/]/).filter(Boolean);
    let current = root;
    for (const segment of segments) {
      current = path.join(current, segment);
      try {
        await fs.promises.mkdir(current, mode === undefined ? undefined : { mode });
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      }
    }
  }

  private refuse(check: string, target: string, why: string, verb: 'write' | 'delete' = 'write'): never {
    const message = `Refused to ${verb} ${target}: path ${why}.`;
    this.logger?.warn(`${message} (check: ${check})`);
    throw new Error(message);
  }

  private fold(p: string): string {
    return foldCase(p, this.platform);
  }

  private isInside(child: string, root: string): boolean {
    const c = this.fold(child);
    const r = this.fold(root);
    if (c === r) return true;
    return c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  }

  /**
   * The project root ({@link getProjectRoot}) when it contains `target`: lexically, or (for
   * a folder opened through a symlink) by its real path, since callers resolve the root
   * before building the target. Other workspace folders never qualify. Only the root itself
   * may be a symlink; everything below it is still checked by the guards in {@link writeFile}.
   */
  private async findWorkspaceRoot(target: string): Promise<string | undefined> {
    const projectRoot = getProjectRoot();
    if (!projectRoot) return undefined;
    const folder = path.resolve(projectRoot);
    if (this.isInside(target, folder)) return folder;
    const real = await fs.promises.realpath(folder).catch(() => undefined);
    return real !== undefined && this.isInside(target, real) ? real : undefined;
  }

  private async realRootOf(root: string, target: string, verb: 'write' | 'delete' = 'write'): Promise<string> {
    try {
      return await fs.promises.realpath(root);
    } catch {
      return this.refuse('workspace-root-realpath', target, 'has a workspace root that cannot be resolved', verb);
    }
  }

  private async lstatOrUndefined(p: string): Promise<fs.Stats | undefined> {
    try {
      return await fs.promises.lstat(p);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  /** Before mkdir: the deepest existing ancestor must resolve inside the real root. */
  private async assertAncestorInside(
    dir: string,
    realRoot: string,
    target: string,
    verb: 'write' | 'delete' = 'write'
  ): Promise<void> {
    let current = dir;
    while (!(await this.lstatOrUndefined(current))) {
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const real = await fs.promises.realpath(current).catch(() => undefined);
    if (real === undefined || !this.isInside(real, realRoot)) {
      this.refuse('ancestor-realpath-containment', target, 'has a parent that resolves outside the workspace', verb);
    }
  }

  /** The parent dir must be a real directory (not a symlink) resolving inside the real root. */
  private async verifyDir(
    dir: string,
    root: string,
    realRoot: string,
    target: string,
    check: string,
    verb: 'write' | 'delete' = 'write'
  ): Promise<void> {
    if (this.fold(dir) !== this.fold(root)) {
      const st = await this.lstatOrUndefined(dir);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) {
        this.refuse(`${check}-not-plain-directory`, target, 'has a parent that is missing or a symlink', verb);
      }
    }
    const real = await fs.promises.realpath(dir).catch(() => undefined);
    if (real === undefined || !this.isInside(real, realRoot)) {
      this.refuse(`${check}-realpath-containment`, target, 'has a parent that resolves outside the workspace', verb);
    }
  }

  /** unlink can fail EPERM/EBUSY/EACCES on Windows (locks, scanners): retry once. A file already gone is fine. */
  private async unlinkWithRetry(target: string): Promise<void> {
    try {
      await fs.promises.unlink(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') return;
      if (!code || !RENAME_RETRY_CODES.has(code)) throw error;
      this.logger?.warn(`delete of ${target} failed (${code}); retrying once.`);
      await this.sleep(RENAME_RETRY_DELAY_MS);
      try {
        await fs.promises.unlink(target);
      } catch (retryError) {
        if ((retryError as NodeJS.ErrnoException)?.code !== 'ENOENT') throw retryError;
      }
    }
  }

  /** rename over an existing file can fail EPERM/EBUSY on Windows: retry a few times with a growing wait. */
  private async renameWithRetry(temp: string, target: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.promises.rename(temp, target);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (!code || !RENAME_RETRY_CODES.has(code) || attempt >= RENAME_ATTEMPTS) throw error;
        this.logger?.warn(`rename onto ${target} failed (${code}); retrying (${attempt}/${RENAME_ATTEMPTS - 1}).`);
        await this.sleep(RENAME_RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  }

  /**
   * Recursively add the name of every `*.permissionset-meta.xml` under `dir` (suffix
   * stripped) to `names`. Symlinked subdirs are NOT followed (`withFileTypes` reports the
   * link, whose `isDirectory()` is false), which keeps the walk confined but diverges
   * from the deploy, which follows symlinks (see the class docstring). `node_modules` and
   * dot-directories are skipped, and an unreadable directory is skipped, not fatal.
   */
  private collectPermissionSetNames(dir: string, names: Set<string>): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      // Missing / unreadable directory (a declared-but-absent package dir, or a
      // subtree we cannot read): nothing to contribute, keep scanning the rest.
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        this.collectPermissionSetNames(path.join(dir, entry.name), names);
      } else if (entry.isFile() && entry.name.endsWith('.permissionset-meta.xml')) {
        const name = entry.name.replace('.permissionset-meta.xml', '');
        // Same-named permission set found in more than one location: the name set
        // silently keeps one. That matches the deploy's own last-wins, but if the two
        // definitions differ one is dropped without trace; surface it so the user can
        // diagnose why an assignment reflects the "wrong" permset.
        if (names.has(name)) {
          this.logger?.warn(
            `Permission set "${name}" is declared in more than one location; ` +
              'only one definition is applied (the deploy resolves this last-wins).'
          );
        }
        names.add(name);
      }
    }
  }

  /**
   * Absolute path of each package directory under the active workspace folder.
   * `warn` (when supplied) is threaded into {@link getPackageDirectories} so
   * recoverable config problems are reported. {@link getSourcePaths} passes `warn`;
   * {@link listPermissionSets} does NOT, to avoid double-logging the same problem when
   * both run in one preview. Caveat: when the deploy step is skipped (the org is
   * already deployed) getSourcePaths does not run, so a config problem seen only by
   * listPermissionSets goes unlogged that preview.
   */
  private resolveSourceRoots(warn?: (message: string) => void): string[] {
    const root = getProjectRoot();
    if (!root) {
      throw new Error('No workspace folder open');
    }
    return getPackageDirectories(root, warn).map(dir => path.join(root, dir));
  }
}
