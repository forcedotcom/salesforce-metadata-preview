/**
 * File system abstraction.
 *
 * Allows the framework to perform file operations without depending
 * on Node.js 'fs' or VS Code workspace APIs directly.
 */
export interface IFileSystem {
  /**
   * Check if a file or directory exists (async).
   * @param path Absolute path
   * @returns True if exists
   */
  exists(path: string): Promise<boolean>;

  /**
   * Check if a file or directory exists (sync).
   * @param path Absolute path
   * @returns True if exists
   */
  existsSync(path: string): boolean;

  /**
   * Check if a path is a directory (sync).
   * @param path Absolute path
   * @returns True if the path is a directory
   */
  isDirectorySync(path: string): boolean;

  /**
   * List files in a directory (async).
   * @param dirPath Absolute directory path
   * @returns Array of file names (not full paths)
   */
  readDirectory(dirPath: string): Promise<string[]>;

  /**
   * List files in a directory (sync).
   * @param dirPath Absolute directory path
   * @returns Array of file names (not full paths)
   */
  readDirectorySync(dirPath: string): string[];

  /**
   * Read file contents (async).
   * @param filePath Absolute file path
   * @returns File contents as string or Buffer
   */
  readFile(filePath: string): Promise<string | Buffer>;

  /**
   * Read file contents (sync).
   * @param filePath Absolute file path
   * @returns File contents as string or Buffer
   */
  readFileSync(filePath: string): string | Buffer;
}
