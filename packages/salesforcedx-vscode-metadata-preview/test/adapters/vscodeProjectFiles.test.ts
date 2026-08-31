import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { VSCodeProjectFiles, getPackageDirectories } from '../../src/adapters/vscodeProjectFiles';

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readdirSync: jest.fn(),
  readFileSync: jest.fn(),
  realpathSync: jest.fn(),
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
    // Default realpath is identity (no symlinks), so real-path confinement matches
    // lexical confinement; the symlink-escape test overrides this per path.
    (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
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

    it('falls back to the default when packageDirectories is not an array', () => {
      (fs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify({ packageDirectories: 'force-app' }));
      expect(getPackageDirectories('/workspace')).toEqual(['force-app/main/default']);
    });

    it('drops paths that escape the workspace root via ..', () => {
      mockProjectJson([{ path: '../../secrets' }, { path: 'force-app' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app']);
    });

    it('drops absolute paths', () => {
      mockProjectJson([{ path: '/etc/passwd' }, { path: 'force-app' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app']);
    });

    it('falls back to the default when every declared path is rejected', () => {
      mockProjectJson([{ path: '../escape' }, { path: '/abs' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app/main/default']);
    });

    it('de-duplicates repeated package directory paths', () => {
      mockProjectJson([{ path: 'force-app' }, { path: 'force-app' }, { path: 'src' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app', 'src']);
    });

    it('reports parse failures and rejected paths through the warn callback', () => {
      const warn = jest.fn();

      mockNoProjectJson();
      getPackageDirectories('/workspace', warn);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not read packageDirectories'));

      warn.mockClear();
      mockProjectJson([{ path: '../../secrets' }]);
      getPackageDirectories('/workspace', warn);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('escapes the project root'));

      warn.mockClear();
      mockProjectJson([{ path: '/abs' }]);
      getPackageDirectories('/workspace', warn);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('absolute'));
    });

    it('drops an in-tree symlink whose real target escapes the workspace root', () => {
      const warn = jest.fn();
      mockProjectJson([{ path: 'evil' }, { path: 'force-app' }]);
      // `evil` is lexically inside /workspace but realpath-resolves outside it.
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) =>
        p === path.resolve('/workspace', 'evil') ? '/etc' : p
      );
      expect(getPackageDirectories('/workspace', warn)).toEqual(['force-app']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('symlink'));
    });

    it('keeps a symlink whose real target stays inside the workspace root', () => {
      mockProjectJson([{ path: 'linked' }]);
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) =>
        p === path.resolve('/workspace', 'linked') ? path.join('/workspace', 'real-pkg') : p
      );
      expect(getPackageDirectories('/workspace')).toEqual(['linked']);
    });

    it('normalizes in-root traversal to a clean relative path (foo/../bar, ./force-app)', () => {
      mockProjectJson([{ path: 'foo/../bar' }, { path: './force-app' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['bar', 'force-app']);
    });

    it('de-duplicates paths that normalize to the same directory (force-app vs ./force-app)', () => {
      mockProjectJson([{ path: 'force-app' }, { path: './force-app' }, { path: 'src/' }]);
      expect(getPackageDirectories('/workspace')).toEqual(['force-app', 'src']);
    });

    it('does not real-path-check a declared directory that does not exist on disk', () => {
      mockProjectJson([{ path: 'not-yet-created' }]);
      // realpathSync throws ENOENT for the missing dir; the lexical guard already
      // passed, so the dir is kept (existence is enforced later in getSourcePaths).
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => {
        if (p === path.resolve('/workspace', 'not-yet-created')) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
        return p;
      });
      expect(getPackageDirectories('/workspace')).toEqual(['not-yet-created']);
    });

    it('rejects a declared directory whose realpath fails for a non-ENOENT reason (EACCES)', () => {
      const warn = jest.fn();
      mockProjectJson([{ path: 'locked' }, { path: 'force-app' }]);
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => {
        if (p === path.resolve('/workspace', 'locked')) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        return p;
      });
      expect(getPackageDirectories('/workspace', warn)).toEqual(['force-app']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be resolved'));
    });

    it('fires onUnparseableConfig for a present-but-unusable file, not for a missing one', () => {
      const onUnparseableConfig = jest.fn();

      // Missing file: expected single-package fallback, must stay quiet.
      mockNoProjectJson();
      getPackageDirectories('/workspace', undefined, onUnparseableConfig);
      expect(onUnparseableConfig).not.toHaveBeenCalled();

      // Present but invalid JSON: a real misconfiguration, must escalate.
      (fs.readFileSync as jest.Mock).mockReturnValue('{ not json');
      getPackageDirectories('/workspace', undefined, onUnparseableConfig);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);

      // Non-array packageDirectories: also unusable, must escalate (the docstring
      // lists this case explicitly).
      onUnparseableConfig.mockClear();
      (fs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify({ packageDirectories: 'force-app' }));
      getPackageDirectories('/workspace', undefined, onUnparseableConfig);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);

      // Present but unreadable (EACCES): escalate as well — it is not the missing
      // single-package fallback.
      onUnparseableConfig.mockClear();
      (fs.readFileSync as jest.Mock).mockImplementation(() => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      });
      getPackageDirectories('/workspace', undefined, onUnparseableConfig);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);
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

    it('forwards config problems to the injected logger', async () => {
      const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn(), child: jest.fn() };
      mockProjectJson([{ path: '../../secrets' }]);
      const files = new VSCodeProjectFiles(logger as any);
      await files.getSourcePaths();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('escapes the project root'));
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

    it('warns when the same permission set name is declared in two package directories', async () => {
      const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn(), child: jest.fn() };
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }]);
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (fs.readdirSync as jest.Mock).mockImplementation((dir: string) =>
        dir.includes('nimbus-core')
          ? ['Shared.permissionset-meta.xml']
          : ['Shared.permissionset-meta.xml', 'Sales.permissionset-meta.xml']
      );
      const files = new VSCodeProjectFiles(logger as any);
      const result = await files.listPermissionSets();
      expect(result.sort()).toEqual(['Sales', 'Shared']);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('"Shared"'));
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
