/**
 * Project-shape abstraction. Hosts tell the engine what to deploy and which
 * permission sets to assign. Deliberately narrow — captures only the two
 * project questions the runtime actually asks, so non-Node hosts (e.g. server
 * hosts streaming metadata from a blob store) can implement it without faking
 * a full filesystem.
 */
/** Result of {@link IProjectFiles.statPath}. Describes the entry itself (symlinks are not followed). */
export interface ProjectFileStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  /** Size in bytes. */
  size: number;
}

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
   */
  readFile?(path: string): Promise<string>;
  /**
   * Write one project text file (UTF-8), creating missing parent folders. Hosts
   * should make the write atomic (temp file + rename). Used for the seed-plan
   * files. Optional: when absent, the SDK skips the write. Rejects on failure.
   */
  writeFile?(path: string, content: string): Promise<void>;
  /**
   * Stat one path WITHOUT following a final symlink (lstat semantics). Resolves
   * `undefined` when the path does not exist; rejects on any other failure.
   * Optional: used by the seed-plan guards. When absent, the SDK skips writing
   * seed-plan files.
   */
  statPath?(path: string): Promise<ProjectFileStat | undefined>;
  /**
   * Resolve a path to its canonical real path (symlinks resolved). Rejects when
   * it cannot be resolved. Optional, same use and fallback as `statPath`.
   */
  realPath?(path: string): Promise<string>;
}
