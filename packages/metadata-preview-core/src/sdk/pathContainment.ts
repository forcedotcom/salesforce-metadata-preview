import * as nodePath from 'node:path';

/**
 * True when `file` is `root` or lies under it. Uses `path.relative` rather than a string
 * prefix, so it is correct for trailing separators, mixed `/` and `\` (Windows), a
 * filesystem root, and sibling names that share a prefix (`/proj` vs `/proj-other`).
 * Case is folded by `path.win32` itself (drive letters and names are case-insensitive
 * there) and never on POSIX. A different Windows drive is not inside.
 *
 * `pathApi` defaults to the host's `path`; pass `path.win32` or `path.posix` to test the
 * other platform's rules from any host.
 */
export function isPathInside(root: string, file: string, pathApi: nodePath.PlatformPath = nodePath): boolean {
  const rel = pathApi.relative(root, file);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel);
}
