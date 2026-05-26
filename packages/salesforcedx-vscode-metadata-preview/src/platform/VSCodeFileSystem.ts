import * as vscode from 'vscode';
import * as fs from 'fs';
import { IFileSystem } from '@salesforce/metadata-preview-core';

/**
 * VS Code implementation of IFileSystem.
 *
 * Uses VSCode API for async operations and Node.js fs for sync operations.
 * Sync operations are needed for ComponentSet.fromSource() via TreeContainer.
 */
export class VSCodeFileSystem implements IFileSystem {
  async exists(path: string): Promise<boolean> {
    try {
      const uri = vscode.Uri.file(path);
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  existsSync(path: string): boolean {
    return fs.existsSync(path);
  }

  isDirectorySync(path: string): boolean {
    try {
      return fs.statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  async readDirectory(dirPath: string): Promise<string[]> {
    try {
      const uri = vscode.Uri.file(dirPath);
      const entries = await vscode.workspace.fs.readDirectory(uri);
      return entries.map(([name]) => name);
    } catch (error) {
      throw new Error(`Failed to read directory ${dirPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  readDirectorySync(dirPath: string): string[] {
    try {
      return fs.readdirSync(dirPath);
    } catch (error) {
      throw new Error(`Failed to read directory ${dirPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async readFile(filePath: string): Promise<Buffer> {
    try {
      const uri = vscode.Uri.file(filePath);
      const content = await vscode.workspace.fs.readFile(uri);
      return Buffer.from(content);
    } catch (error) {
      throw new Error(`Failed to read file ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  readFileSync(filePath: string): Buffer {
    try {
      return fs.readFileSync(filePath);
    } catch (error) {
      throw new Error(`Failed to read file ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
