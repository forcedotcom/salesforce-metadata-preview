/** Result of {@link IProjectFiles.statPath}. Describes the entry itself (symlinks are not followed). */
export interface ProjectFileStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  /** Size in bytes. */
  size: number;
}

/**
 * Host-implemented access to the project's files. Hosts tell the engine what to
 * deploy and which permission sets to assign, and optionally how to read, write,
 * stat and list files. Non-Node hosts (e.g. a server streaming from a blob store)
 * implement it without faking a full filesystem.
 *
 * Required: `getSourcePaths`, `listPermissionSets`.
 * Optional: `readFile`, `writeFile`, `statPath`, `realPath`, `listFiles`, `isPathInside`, `seedPlanDir`. The SDK
 * degrades when one is absent (skips the step or falls back) and never fails on it.
 */
export interface IProjectFiles {
  /**
   * Source paths for `ComponentSet.fromSource()`. Always an `{ fsPaths: string[] }`
   * shape — single-path hosts (VS Code) wrap their one path in a 1-element
   * array; multi-path hosts (a web/server host, or projects with multiple
   * `packageDirectories`) supply the full list.
   */
  getSourcePaths(): Promise<{ fsPaths: string[] }>;
  /** Permission-set names (without .permissionset-meta.xml suffix) to assign. */
  listPermissionSets(): Promise<string[]>;
  /**
   * Read one project text file (UTF-8) given a path the plugin was already
   * handed. Lets a plugin make a source-of-truth check against deployed
   * metadata before an org query — e.g. detecting a UIBundle-backed
   * CustomApplication from a `<uiBundle>` element in its `app-meta.xml` — WITHOUT
   * the SDK reaching for `fs` directly (a non-Node host reads from wherever it
   * sourced the file: a blob store, a mount, an in-memory workspace).
   *
   * Optional: a host that can't (or won't) service arbitrary file reads may omit
   * it. Callers MUST treat both an absent method and a rejection as "couldn't
   * read" and degrade — never fail the operation on it. Rejects on a
   * missing/unreadable file (consistent with `getSourcePaths`).
   *
   * `options.maxBytes`: a read cap. When given, the host must reject, without reading the
   * whole file, if the file is not a regular file or is bigger than `maxBytes`. Optional: a
   * host (or a caller) that does not pass or support it reads as before.
   */
  readFile?(path: string, options?: { maxBytes?: number }): Promise<string>;
  /**
   * Write one project text file (UTF-8), creating missing parent folders. Hosts
   * should make the write atomic (temp file + rename). Used for the seed-plan
   * files. Optional: when absent, the SDK skips the write. Rejects on failure.
   * Hosts must confine writes to the workspace and refuse symlinks; the SDK's
   * own path guards are not a substitute for the host's. A host write is generic
   * and may replace any regular file: the "only overwrite a file we generated"
   * guard is the caller's (the seed-plan writer owns it), not the host's.
   *
   * `options.exclusive`: create the file only if it does not exist (like open flag
   * `wx`) and reject with `code: 'EEXIST'` otherwise. Optional: a host that ignores
   * it just writes the file.
   */
  writeFile?(path: string, content: string, options?: { exclusive?: boolean }): Promise<void>;
  /**
   * Stat one path WITHOUT following a final symlink (lstat semantics). Resolves
   * `undefined` when the path does not exist; rejects on any other failure.
   * Optional: used by the `.seed-plan` guards. When absent, the SDK skips writing
   * `.seed-plan` files.
   */
  statPath?(path: string): Promise<ProjectFileStat | undefined>;
  /**
   * Delete one seed plan file (`<projectRoot>/.seed-plan/<object>.json`) so a corrupted plan
   * is gone before its replacement is written. The SDK only calls it with a path that passed
   * its plan guards, and a host must refuse any other path (not a regular `.json` file in a
   * `.seed-plan` folder inside the workspace). A missing file is not an error. Optional: when
   * absent, the corrupted file is overwritten by the next successful write instead.
   */
  deleteFile?(path: string): Promise<void>;
  /**
   * Resolve a path to its canonical real path (symlinks resolved). Rejects when
   * it cannot be resolved. Optional, same use and fallback as `statPath`.
   */
  realPath?(path: string): Promise<string>;
  /**
   * List every file (recursive, files only, absolute or host-native paths) under
   * the given roots. Lets the seed scan enumerate source through the host's own
   * file system (virtual workspaces, blob stores) instead of SDR's sync node fs.
   * Implementations should skip `node_modules` and `.git`, stay inside the roots,
   * and guard against symlink loops.
   *
   * `limit` (optional) caps how many files are collected: an implementation should stop
   * walking once it has `limit` files, so a huge tree is not fully enumerated. The order
   * must be deterministic (same tree, same list), so the files kept under a cap do not
   * vary between runs. The seed scan passes `MAX_SCAN_FILES + 1`, so exceeding the cap is
   * still detectable.
   *
   * Optional: when absent, the seed scan finds nothing (best-effort). A rejection is
   * logged and also finds nothing. Note SDR still reads `.forceignore` through node fs.
   */
  listFiles?(roots: string[], limit?: number): Promise<string[]>;
  /**
   * Absolute path of the project root (the folder holding `sfdx-project.json`,
   * within the workspace). The host defines it in one place; the SDK places
   * `.seed-plan/` there. Optional: when absent or it resolves `undefined` (or
   * rejects), the SDK writes no seed-plan files and logs a warning.
   */
  getProjectRoot?(): Promise<string | undefined>;
  /**
   * Name of the folder (directly under the project root) that holds the seed-plan
   * files. The host owns it so it can recognise those files itself (e.g. to ignore
   * them in its own change tracking). The SDK has no default: when absent, or not a
   * single plain folder name (empty, `.`, `..`, or containing `/`, `\`, NUL or `:`, or
   * with leading or trailing whitespace), the SDK writes no seed-plan files and logs
   * a warning.
   */
  seedPlanDir?: string;
  /**
   * True when `file` is `root` or lies under it. The host decides, because containment
   * rules are file-system specific (separators, drive letters, case folding). Both
   * arguments are host-native paths. Used by the seed scan to keep reads inside the
   * source roots and to group listed files by root.
   *
   * Optional: when absent, the seed scan finds nothing.
   */
  isPathInside?(root: string, file: string): boolean;
}
