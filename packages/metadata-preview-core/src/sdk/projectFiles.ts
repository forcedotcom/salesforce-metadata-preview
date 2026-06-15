/**
 * Project-shape abstraction. Hosts tell the engine what to deploy and which
 * permission sets to assign. Deliberately narrow — captures only the two
 * project questions the runtime actually asks, so non-Node hosts (e.g. server
 * hosts streaming metadata from a blob store) can implement it without faking
 * a full filesystem.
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
}
