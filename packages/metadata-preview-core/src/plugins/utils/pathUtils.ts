/**
 * Platform-agnostic path utilities.
 *
 * These are simple alternatives to Node.js 'path' module for use in plugins.
 */

/**
 * Extract the filename from a file path (works with both / and \ separators).
 *
 * @param filePath Full file path
 * @param ext Optional extension to remove (e.g., '.cls')
 * @returns Filename without directory path
 *
 * @example
 * basename('/force-app/main/default/classes/MyClass.cls', '.cls')
 * // returns 'MyClass'
 */
export function basename(filePath: string, ext?: string): string {
  // Handle both forward and back slashes
  const parts = filePath.split(/[\\/]/);
  let filename = parts[parts.length - 1] || '';

  // Remove extension if provided
  if (ext && filename.endsWith(ext)) {
    filename = filename.slice(0, -ext.length);
  }

  return filename;
}
