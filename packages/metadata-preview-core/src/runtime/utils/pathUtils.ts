/**
 * Platform-agnostic path utility for joining paths.
 *
 * Simple alternative to Node.js path.join() for runtime use.
 */

/**
 * Join path segments using forward slashes.
 *
 * @param paths Path segments to join
 * @returns Joined path
 *
 * @example
 * join('force-app', 'main', 'default', 'permissionsets')
 * // returns 'force-app/main/default/permissionsets'
 */
export function join(...paths: string[]): string {
  return paths
    .filter(p => p && p.length > 0)
    .join('/')
    .replace(/\/+/g, '/'); // Collapse multiple slashes
}
