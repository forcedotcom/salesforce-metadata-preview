import { TreeContainer } from '@salesforce/source-deploy-retrieve';
import { IFileSystem } from '../../sdk';
import { Readable } from 'stream';
import type { SourcePath } from '@salesforce/source-deploy-retrieve';

/**
 * TreeContainer adapter that wraps IFileSystem abstraction.
 *
 * This makes ComponentSet.fromSource() platform-agnostic by allowing
 * the SDR library to use our IFileSystem abstraction instead of directly
 * accessing the disk via Node.js fs module.
 *
 * @example
 * ```typescript
 * const treeContainer = new FileSystemTreeContainer(fileSystem);
 * const componentSet = ComponentSet.fromSource({
 *   fsPaths: [projectSource],
 *   tree: treeContainer
 * });
 * ```
 */
export class FileSystemTreeContainer extends TreeContainer {
  private readonly fileSystem: IFileSystem;

  constructor(fileSystem: IFileSystem, cwd?: string) {
    super(cwd);
    this.fileSystem = fileSystem;
  }

  /**
   * Check if a file or directory exists.
   */
  exists(fsPath: SourcePath): boolean {
    const path = this.getUpdatedFsPath(fsPath);
    return this.fileSystem.existsSync(path);
  }

  /**
   * Check if a path is a directory.
   */
  isDirectory(fsPath: SourcePath): boolean {
    const path = this.getUpdatedFsPath(fsPath);
    return this.fileSystem.isDirectorySync(path);
  }

  /**
   * Read the contents of a directory.
   */
  readDirectory(fsPath: SourcePath): string[] {
    const path = this.getUpdatedFsPath(fsPath);
    return this.fileSystem.readDirectorySync(path);
  }

  /**
   * Read file contents asynchronously.
   */
  async readFile(fsPath: SourcePath): Promise<Buffer> {
    const path = this.getUpdatedFsPath(fsPath);
    const content = await this.fileSystem.readFile(path);
    return content instanceof Buffer ? content : Buffer.from(content);
  }

  /**
   * Read file contents synchronously.
   */
  readFileSync(fsPath: SourcePath): Buffer {
    const path = this.getUpdatedFsPath(fsPath);
    const content = this.fileSystem.readFileSync(path);
    return content instanceof Buffer ? content : Buffer.from(content);
  }

  /**
   * Create a readable stream from a file.
   */
  stream(fsPath: SourcePath): Readable {
    const content = this.readFileSync(fsPath);
    return Readable.from([content]);
  }
}
