import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { VSCodeProjectFiles, getPackageDirectories } from '../../src/adapters/vscodeProjectFiles';

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readdirSync: jest.fn(),
  readFileSync: jest.fn(),
  promises: { readFile: jest.fn() }
}));

/** Make readFileSync return the given sfdx-project.json content. */
const mockProjectJson = (packageDirectories: Array<{ path?: string }>): void => {
  (fs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify({ packageDirectories }));
};

/** Make readFileSync behave as if sfdx-project.json is absent. */
const mockNoProjectJson = (): void => {
  (fs.readFileSync as jest.Mock).mockImplementation(() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  });
};

describe('VSCodeProjectFiles', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
    // Default: every resolved path exists (overridden per-test as needed).
    (fs.existsSync as jest.Mock).mockReturnValue(true);
  });

  describe('getPackageDirectories', () => {
    it('returns each declared packageDirectories path', () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }, { path: 'nimbus-finance' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['nimbus-core', 'nimbus-sales', 'nimbus-finance']);
    });

    it('falls back to the default when sfdx-project.json is missing', () => {
      mockNoProjectJson();
      expect(getPackageDirectories('/workspace')).toEqual(['force-app/main/default']);
    });

    it('falls back to the default when sfdx-project.json is not valid JSON', () => {
      (fs.readFileSync as jest.Mock).mockReturnValue('{ not json');
      expect(getPackageDirectories('/workspace')).toEqual(['force-app/main/default']);
    });

    it('falls back to the default when packageDirectories is empty or entries have no path', () => {
      mockProjectJson([]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app/main/default']);
      mockProjectJson([{}, { path: '   ' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app/main/default']);
    });
  });

  describe('getSourcePaths', () => {
    it('returns one absolute fsPath per package directory that exists on disk', async () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }]);
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({
        fsPaths: [path.join('/workspace', 'nimbus-core'), path.join('/workspace', 'nimbus-sales')]
      });
    });

    it('falls back to force-app/main/default for a conventional single-package project', async () => {
      mockNoProjectJson();
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({ fsPaths: [path.join('/workspace', 'force-app/main/default')] });
    });

    it('skips declared package directories that do not exist on disk', async () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-ghost' }]);
      (fs.existsSync as jest.Mock).mockImplementation((p: string) => !p.endsWith('nimbus-ghost'));
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({ fsPaths: [path.join('/workspace', 'nimbus-core')] });
    });

    it('returns the resolved roots unchanged when none exist, so the deploy surfaces the real error', async () => {
      mockProjectJson([{ path: 'nimbus-core' }]);
      (fs.existsSync as jest.Mock).mockReturnValue(false);
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({ fsPaths: [path.join('/workspace', 'nimbus-core')] });
    });

    it('throws when no workspace folder is open', async () => {
      (vscode.workspace as any).workspaceFolders = undefined;
      const files = new VSCodeProjectFiles();
      await expect(files.getSourcePaths()).rejects.toThrow('No workspace folder open');
    });
  });

  describe('listPermissionSets', () => {
    it('returns names without the .permissionset-meta.xml suffix', async () => {
      mockNoProjectJson();
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (fs.readdirSync as jest.Mock).mockReturnValue([
        'Admin.permissionset-meta.xml',
        'Viewer.permissionset-meta.xml',
        'README.md'
      ]);
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result).toEqual(['Admin', 'Viewer']);
    });

    it('aggregates and de-duplicates across multiple package directories', async () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }]);
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (fs.readdirSync as jest.Mock).mockImplementation((dir: string) =>
        dir.includes('nimbus-core')
          ? ['Admin.permissionset-meta.xml', 'Shared.permissionset-meta.xml']
          : ['Sales.permissionset-meta.xml', 'Shared.permissionset-meta.xml']
      );
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result.sort()).toEqual(['Admin', 'Sales', 'Shared']);
    });

    it('returns [] when no permissionsets directory exists in any package dir', async () => {
      mockNoProjectJson();
      (fs.existsSync as jest.Mock).mockImplementation((p: string) => !p.endsWith('permissionsets'));
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result).toEqual([]);
    });
  });

  describe('readFile', () => {
    it('returns the file contents (UTF-8)', async () => {
      (fs.promises.readFile as jest.Mock).mockResolvedValue(
        '<CustomApplication><uiBundle>c__X</uiBundle></CustomApplication>'
      );
      const files = new VSCodeProjectFiles();
      const result = await files.readFile('/workspace/nimbus-core/main/default/applications/X.app-meta.xml');
      expect(result).toBe('<CustomApplication><uiBundle>c__X</uiBundle></CustomApplication>');
      expect(fs.promises.readFile).toHaveBeenCalledWith(
        '/workspace/nimbus-core/main/default/applications/X.app-meta.xml',
        'utf-8'
      );
    });

    it('propagates a missing-file error (ENOENT)', async () => {
      (fs.promises.readFile as jest.Mock).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      const files = new VSCodeProjectFiles();
      await expect(files.readFile('/nope.xml')).rejects.toThrow('ENOENT');
    });
  });
});
