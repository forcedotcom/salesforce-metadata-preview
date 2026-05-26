/**
 * Simple glob pattern matcher for file paths.
 *
 * Supports patterns like:
 * - `** /*.ext` - matches any file with .ext extension at any depth
 * - `** /filename.ext` - matches specific filename at any depth
 * - `path/to/file.ext` - exact match
 *
 * @param filePath File path to test (will be normalized to forward slashes)
 * @param pattern Glob pattern
 * @returns True if the path matches the pattern
 */
export function matchPattern(filePath: string, pattern: string): boolean {
  // Normalize path separators to forward slashes
  const normalizedPath = filePath.replace(/\\/g, '/');

  // Handle **/* prefix (matches any depth)
  if (pattern.startsWith('**/')) {
    const suffix = pattern.slice(3); // Remove '**/'

    // If suffix is just *.ext, check if path ends with .ext
    if (suffix.startsWith('*.')) {
      const extension = suffix.slice(1); // Remove '*', keep the dot
      return normalizedPath.endsWith(extension);
    }

    // For other patterns, check if the path ends with the suffix
    return normalizedPath.endsWith(suffix);
  }

  // Exact match
  return normalizedPath === pattern;
}
