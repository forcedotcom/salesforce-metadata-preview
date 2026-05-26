import { IPreviewOrgStore, PreviewOrgMetadata } from '@salesforce/metadata-preview-core';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';

/**
 * VS Code implementation of IPreviewOrgStore.
 *
 * Stores preview org metadata in the global ~/.sfdx directory.
 * Each preview org is stored in a separate file: {orgId}.preview.json
 * Uses atomic write-rename pattern to prevent data corruption.
 */
export class VSCodePreviewOrgStore implements IPreviewOrgStore {
  private readonly writeLocks = new Map<string, Promise<void>>();

  constructor() {}

  private async getSfdxDir(): Promise<string> {
    const homeDir = os.homedir();
    const sfdxDir = path.join(homeDir, '.sfdx');

    // Ensure .sfdx directory exists
    try {
      await fs.mkdir(sfdxDir, { recursive: true });
    } catch (error) {
      throw new Error(`Failed to create .sfdx directory: ${error instanceof Error ? error.message : String(error)}`);
    }

    return sfdxDir;
  }

  private async getFilePath(orgId: string): Promise<string> {
    const sfdxDir = await this.getSfdxDir();
    return path.join(sfdxDir, `${orgId}.preview.json`);
  }

  async get(orgId: string): Promise<PreviewOrgMetadata | undefined> {
    try {
      const filePath = await this.getFilePath(orgId);
      const data = await fs.readFile(filePath, 'utf-8');
      return JSON.parse(data) as PreviewOrgMetadata;
    } catch {
      // File doesn't exist
      return undefined;
    }
  }

  async save(orgId: string, metadata: Partial<PreviewOrgMetadata>): Promise<void> {
    // Prevent concurrent writes to the same org file
    const existingLock = this.writeLocks.get(orgId);
    if (existingLock) {
      await existingLock;
    }

    const writeLock = this.performSave(orgId, metadata);
    this.writeLocks.set(orgId, writeLock);

    try {
      await writeLock;
    } finally {
      this.writeLocks.delete(orgId);
    }
  }

  private async performSave(orgId: string, metadata: Partial<PreviewOrgMetadata>): Promise<void> {
    const filePath = await this.getFilePath(orgId);
    const existing = await this.get(orgId);

    const updated: PreviewOrgMetadata = {
      orgId,
      ...existing,
      ...metadata
    };

    // Use atomic write-rename pattern to prevent corruption
    const tempPath = `${filePath}.tmp`;
    try {
      await fs.writeFile(tempPath, JSON.stringify(updated, null, 2), 'utf-8');
      await fs.rename(tempPath, filePath);
    } catch (error) {
      // Clean up temp file if rename failed
      try {
        await fs.unlink(tempPath);
      } catch {
        // Ignore cleanup errors
      }
      throw error;
    }
  }

  async list(): Promise<PreviewOrgMetadata[]> {
    const sfdxDir = await this.getSfdxDir();

    try {
      const files = await fs.readdir(sfdxDir);
      const previewFiles = files.filter(f => f.endsWith('.preview.json'));

      const orgs: PreviewOrgMetadata[] = [];
      for (const file of previewFiles) {
        try {
          const filePath = path.join(sfdxDir, file);
          const data = await fs.readFile(filePath, 'utf-8');
          orgs.push(JSON.parse(data) as PreviewOrgMetadata);
        } catch {
          // Skip invalid files
        }
      }

      return orgs;
    } catch {
      return [];
    }
  }

  async delete(orgId: string): Promise<void> {
    try {
      const filePath = await this.getFilePath(orgId);
      await fs.unlink(filePath);
    } catch {
      // File doesn't exist, nothing to delete
    }
  }

  async exists(orgId: string): Promise<boolean> {
    try {
      const filePath = await this.getFilePath(orgId);
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
