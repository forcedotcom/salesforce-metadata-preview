import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import type { IProjectFiles } from '@salesforce/metadata-preview-core';
import { VSCodeProjectFiles, getPackageDirectories, isPathInside } from '../../src/adapters/vscodeProjectFiles';

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readdirSync: jest.fn(),
  readFileSync: jest.fn(),
  realpathSync: jest.fn(),
  promises: {
    readFile: jest.fn(),
    writeFile: jest.fn(),
    mkdir: jest.fn(),
    rename: jest.fn(),
    rm: jest.fn(),
    realpath: jest.fn(),
    readdir: jest.fn(),
    stat: jest.fn(),
    lstat: jest.fn()
  }
}));

// Workspace root for every fixture. path.resolve makes it absolute on BOTH OSes ('/workspace'
// on POSIX, '<drive>:\workspace' on Windows); a bare '/workspace' is not absolute on Windows,
// so the code's own path.resolve would drive-prefix it, mismatch fs.realpathSync, and reject
// every package dir. Keying all roots/mocks/expected paths off this keeps them consistent.
const WORKSPACE = path.resolve('/workspace');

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

// Dirent-like factories for the `readdirSync(dir, { withFileTypes: true })` walk in
// collectPermissionSetNames. A symlink reports isDirectory()/isFile() both false (the
// link itself, not its target), so the walk neither recurses into it nor treats it as
// a permission-set file, which is exactly the confinement the real fs gives us.
type Dirent = { name: string; isDirectory(): boolean; isFile(): boolean };
const dir = (name: string): Dirent => ({ name, isDirectory: () => true, isFile: () => false });
const file = (name: string): Dirent => ({ name, isDirectory: () => false, isFile: () => true });
const symlink = (name: string): Dirent => ({ name, isDirectory: () => false, isFile: () => false });

/**
 * Mock `fs.readdirSync(dir, { withFileTypes: true })` against a directory tree keyed by
 * absolute path. A path absent from the tree throws ENOENT, mirroring a missing or
 * unreadable directory (which collectPermissionSetNames swallows and keeps scanning).
 */
const mockFsTree = (tree: Record<string, Dirent[]>): void => {
  (fs.readdirSync as jest.Mock).mockImplementation((p: string) => {
    const entries = tree[p];
    if (!entries) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }
    return entries;
  });
};

describe('VSCodeProjectFiles', () => {
  // The win32 tests jest.doMock('path', win32); isolateModules only scopes the module registry,
  // not the mock registration, so undo it or it leaks into later tests and files' requires.
  afterEach(() => {
    jest.dontMock('path');
    jest.resetModules();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: WORKSPACE } }];
    // Default: every resolved path exists (overridden per-test as needed).
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    // Default realpath is identity (no symlinks), so real-path confinement matches
    // lexical confinement; the symlink-escape test overrides this per path.
    (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
  });

  describe('getPackageDirectories', () => {
    it('returns each declared packageDirectories path', () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }, { path: 'nimbus-finance' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['nimbus-core', 'nimbus-sales', 'nimbus-finance']);
    });

    it('falls back to the default when sfdx-project.json is missing', () => {
      mockNoProjectJson();
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app/main/default']);
    });

    it('falls back to the default when sfdx-project.json is not valid JSON', () => {
      (fs.readFileSync as jest.Mock).mockReturnValue('{ not json');
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app/main/default']);
    });

    it('parses a sfdx-project.json saved with a leading UTF-8 BOM', () => {
      // Windows editors often prepend a BOM (U+FEFF). A bare JSON.parse throws on it,
      // but the Salesforce CLI trims first and reads the file fine; getPackageDirectories
      // must match, or a valid multi-package project silently falls back to the default
      // and warns/escalates about a file the deploy considers perfectly valid.
      const warn = jest.fn();
      const onUnparseableConfig = jest.fn();
      (fs.readFileSync as jest.Mock).mockReturnValue(
        String.fromCharCode(0xfeff) +
          JSON.stringify({ packageDirectories: [{ path: 'nimbus-core' }, { path: 'nimbus-sales' }] })
      );
      expect(getPackageDirectories(WORKSPACE, warn, onUnparseableConfig)).toEqual(['nimbus-core', 'nimbus-sales']);
      expect(warn).not.toHaveBeenCalled();
      expect(onUnparseableConfig).not.toHaveBeenCalled();
    });

    it('falls back to the default when packageDirectories is empty or entries have no path', () => {
      mockProjectJson([]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app/main/default']);
      mockProjectJson([{}, { path: '   ' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app/main/default']);
    });

    it('falls back to the default when packageDirectories is not an array', () => {
      (fs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify({ packageDirectories: 'force-app' }));
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app/main/default']);
    });

    it('drops a nullish or non-string element without discarding valid sibling package dirs', () => {
      // A stray `null`, a non-string `path` (e.g. an unquoted number), or a pathless `{}`
      // beside valid entries must be dropped PER-ENTRY, not throw and take the whole list
      // down to the default. Build the JSON directly since these shapes do not fit
      // mockProjectJson's `{ path?: string }[]`. The `{ path: 123 }` case is the
      // regression guard: `d?.path?.trim()` would throw on it and discard every sibling.
      const warn = jest.fn();
      (fs.readFileSync as jest.Mock).mockReturnValue(
        JSON.stringify({ packageDirectories: [{ path: 'force-app' }, null, { path: 123 }, {}, { path: 'src' }] })
      );
      expect(getPackageDirectories(WORKSPACE, warn)).toEqual(['force-app', 'src']);
      // Bad elements are dropped on the happy path (the catch never runs), so no warning
      // of ANY kind fires: the real contract, stronger than "no parse-failure warning".
      expect(warn).not.toHaveBeenCalled();
    });

    it('drops paths that escape the workspace root via ..', () => {
      mockProjectJson([{ path: '../../secrets' }, { path: 'force-app' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app']);
    });

    it('drops absolute paths', () => {
      mockProjectJson([{ path: '/etc/passwd' }, { path: 'force-app' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app']);
    });

    it('falls back to the default when every declared path is rejected', () => {
      mockProjectJson([{ path: '../escape' }, { path: '/abs' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app/main/default']);
    });

    it('de-duplicates repeated package directory paths', () => {
      mockProjectJson([{ path: 'force-app' }, { path: 'force-app' }, { path: 'src' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app', 'src']);
    });

    it('reports parse failures and rejected paths through the warn callback', () => {
      const warn = jest.fn();

      mockNoProjectJson();
      getPackageDirectories(WORKSPACE, warn);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not read packageDirectories'));

      warn.mockClear();
      mockProjectJson([{ path: '../../secrets' }]);
      getPackageDirectories(WORKSPACE, warn);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('escapes the project root'));

      warn.mockClear();
      mockProjectJson([{ path: '/abs' }]);
      getPackageDirectories(WORKSPACE, warn);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('absolute'));
    });

    it('drops an in-tree symlink whose real target escapes the workspace root', () => {
      const warn = jest.fn();
      mockProjectJson([{ path: 'evil' }, { path: 'force-app' }]);
      // `evil` is lexically inside /workspace but realpath-resolves outside it.
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) =>
        p === path.resolve(WORKSPACE, 'evil') ? '/etc' : p
      );
      expect(getPackageDirectories(WORKSPACE, warn)).toEqual(['force-app']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('symlink'));
    });

    it('keeps a symlink whose real target stays inside the workspace root', () => {
      mockProjectJson([{ path: 'linked' }]);
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) =>
        p === path.resolve(WORKSPACE, 'linked') ? path.join(WORKSPACE, 'real-pkg') : p
      );
      expect(getPackageDirectories(WORKSPACE)).toEqual(['linked']);
    });

    it('normalizes in-root traversal to a clean relative path (foo/../bar, ./force-app)', () => {
      mockProjectJson([{ path: 'foo/../bar' }, { path: './force-app' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['bar', 'force-app']);
    });

    it('normalizes a package dir that resolves to the project root to "."', () => {
      // The whole project as one package ('.', './', or 'src/..') is legal SFDX and
      // resolves to the root; it must come back as '.' (not '' or the absolute root)
      // so the watcher can special-case its glob (see extension.ts) and the deploy can
      // path.join it back to the root.
      mockProjectJson([{ path: '.' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['.']);
      mockProjectJson([{ path: 'src/..' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['.']);
    });

    it('de-duplicates paths that normalize to the same directory (force-app vs ./force-app)', () => {
      mockProjectJson([{ path: 'force-app' }, { path: './force-app' }, { path: 'src/' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app', 'src']);
    });

    it('keeps and orders multi-segment package directories (POSIX)', () => {
      // On POSIX path.relative already yields `/`, so this does NOT exercise the
      // separator conversion (that is the win32 test below); it only pins that a
      // multi-segment dir is kept and order is preserved.
      mockProjectJson([{ path: 'packages/core' }, { path: 'packages/ui' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['packages/core', 'packages/ui']);
    });

    it('normalizes multi-segment paths to POSIX separators under Windows path semantics (both return branches)', () => {
      // The suite runs on POSIX, where path.relative already yields `/`, so the
      // split(path.sep).join('/') normalization is a no-op and cannot be exercised
      // natively. Re-require the module against win32 path semantics to actually
      // drive the fix: under win32 path.relative returns `packages\core`, which must
      // be converted to `packages/core` so the vscode.RelativePattern watcher glob
      // matches (VS Code treats `\` as an escape, not a separator). Cover BOTH return
      // sites in confine(), which normalize independently: a dir that exists on disk
      // (normal branch) and a declared-but-missing dir whose realpath throws ENOENT
      // (the ENOENT-keep branch). getPackageDirectories takes the root as a param and
      // never reads `vscode`, so only `fs` needs configuring.
      jest.isolateModules(() => {
        const win32 = jest.requireActual('path').win32;
        jest.doMock('path', () => win32);
        const fsWin = require('fs');
        fsWin.readFileSync.mockReturnValue(
          JSON.stringify({ packageDirectories: [{ path: 'packages/core' }, { path: 'packages/missing' }] })
        );
        // `packages/core` exists (identity realpath -> normal branch); `packages/missing`
        // throws ENOENT (-> ENOENT-keep branch). Both must come back with `/` separators.
        const missing = win32.resolve('C:\\workspace', 'packages/missing');
        fsWin.realpathSync.mockImplementation((p: string) => {
          if (p === missing) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          return p;
        });
        fsWin.existsSync.mockReturnValue(true);
        const { getPackageDirectories: getPkgWin } = require('../../src/adapters/vscodeProjectFiles');
        expect(getPkgWin('C:\\workspace')).toEqual(['packages/core', 'packages/missing']);
      });
    });

    it('rejects a Windows mixed-separator escape (..\\..\\secrets) under win32 path semantics', () => {
      // On Windows `\` is a separator, so `..\..\secrets` climbs out of the project; on
      // POSIX it's a legal filename char (harmless), and every other test runs the POSIX
      // orientation only. Re-require against win32 path semantics to pin that the
      // whole-prefix compare still rejects the escape. (Casing case covered below.)
      const warn = jest.fn();
      jest.isolateModules(() => {
        const win32 = jest.requireActual('path').win32;
        jest.doMock('path', () => win32);
        const fsWin = require('fs');
        fsWin.readFileSync.mockReturnValue(
          JSON.stringify({ packageDirectories: [{ path: '..\\..\\secrets' }, { path: 'force-app' }] })
        );
        fsWin.realpathSync.mockImplementation((p: string) => p); // identity: no symlinks
        fsWin.existsSync.mockReturnValue(true);
        const { getPackageDirectories: getPkgWin } = require('../../src/adapters/vscodeProjectFiles');
        expect(getPkgWin('C:\\workspace', warn)).toEqual(['force-app']);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('escapes the project root'));
      });
    });

    it('keeps an inside dir whose drive-letter case differs from the root on Windows', () => {
      // `C:\` and `c:\` name the same (case-insensitive) volume, so a case-sensitive
      // compare would wrongly reject an inside dir whose casing differs from the root.
      // Simulate win32 path semantics + platform, realpath returning a lowercased root but
      // a capitalized child; the dir must be KEPT (`['force-app']` proves the fold fired).
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        jest.isolateModules(() => {
          const win32 = jest.requireActual('path').win32;
          jest.doMock('path', () => win32);
          const fsWin = require('fs');
          fsWin.readFileSync.mockReturnValue(JSON.stringify({ packageDirectories: [{ path: 'force-app' }] }));
          const child = win32.resolve('C:\\workspace', 'force-app'); // C:\workspace\force-app
          fsWin.realpathSync.mockImplementation((p: string) => {
            if (p === 'C:\\workspace') return 'c:\\workspace'; // root real-resolves lowercase
            if (p === child) return 'C:\\Workspace\\force-app'; // child real-resolves capitalized
            return p;
          });
          fsWin.existsSync.mockReturnValue(true);
          const { getPackageDirectories: getPkgWin } = require('../../src/adapters/vscodeProjectFiles');
          expect(getPkgWin('C:\\workspace')).toEqual(['force-app']);
        });
      } finally {
        Object.defineProperty(process, 'platform', { value: originalPlatform });
      }
    });

    it('does not real-path-check a declared directory that does not exist on disk', () => {
      mockProjectJson([{ path: 'not-yet-created' }]);
      // realpathSync throws ENOENT for the missing dir; the lexical guard already
      // passed, so the dir is kept (existence is enforced later in getSourcePaths).
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => {
        if (p === path.resolve(WORKSPACE, 'not-yet-created')) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
        return p;
      });
      expect(getPackageDirectories(WORKSPACE)).toEqual(['not-yet-created']);
    });

    it('rejects a declared directory whose realpath fails for a non-ENOENT reason (EACCES)', () => {
      const warn = jest.fn();
      mockProjectJson([{ path: 'locked' }, { path: 'force-app' }]);
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => {
        if (p === path.resolve(WORKSPACE, 'locked')) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        return p;
      });
      expect(getPackageDirectories(WORKSPACE, warn)).toEqual(['force-app']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be resolved'));
    });

    it('fails closed to the default when the workspace root itself cannot be realpath-resolved', () => {
      // If realpathSync(workspaceRoot) throws we can't verify any declared dir's real
      // target, so we refuse them all and fall back to the default. `linked` real-resolves
      // OUTSIDE the root; that it is NOT returned pins the fail-closed behavior.
      const warn = jest.fn();
      mockProjectJson([{ path: '../escape' }, { path: 'force-app' }, { path: 'linked' }]);
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => {
        if (p === WORKSPACE) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        if (p === path.resolve(WORKSPACE, 'linked')) return '/etc';
        return p;
      });
      expect(getPackageDirectories(WORKSPACE, warn)).toEqual(['force-app/main/default']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not resolve workspace root'));
    });

    it('returns [] when even the fallback default is an in-tree symlink escaping the root', () => {
      // The default fallback is confined too: if force-app/main/default is itself a
      // symlink escaping the root, confine() rejects it and getPackageDirectories returns
      // [] (getSourcePaths then fails loudly) rather than deploying the symlink target.
      const warn = jest.fn();
      mockNoProjectJson(); // missing config -> fallback path
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => {
        if (p === path.resolve(WORKSPACE, 'force-app/main/default')) return '/etc';
        return p; // the workspace root resolves fine
      });
      expect(getPackageDirectories(WORKSPACE, warn)).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('symlink'));
    });

    it('fires onUnparseableConfig for a present-but-unusable file, not for a missing one', () => {
      const onUnparseableConfig = jest.fn();

      // Missing file: expected single-package fallback, must stay quiet.
      mockNoProjectJson();
      getPackageDirectories(WORKSPACE, undefined, onUnparseableConfig);
      expect(onUnparseableConfig).not.toHaveBeenCalled();

      // Present but invalid JSON: a real misconfiguration, must escalate.
      (fs.readFileSync as jest.Mock).mockReturnValue('{ not json');
      getPackageDirectories(WORKSPACE, undefined, onUnparseableConfig);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);

      // Non-array packageDirectories: also unusable, must escalate (the docstring
      // lists this case explicitly).
      onUnparseableConfig.mockClear();
      (fs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify({ packageDirectories: 'force-app' }));
      getPackageDirectories(WORKSPACE, undefined, onUnparseableConfig);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);

      // Present but unreadable (EACCES): escalate as well, since it is not the missing
      // single-package fallback.
      onUnparseableConfig.mockClear();
      (fs.readFileSync as jest.Mock).mockImplementation(() => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      });
      getPackageDirectories(WORKSPACE, undefined, onUnparseableConfig);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);
    });

    it('escalates a present-but-non-object JSON root ([], number, string, boolean) and falls back', () => {
      // A top-level array or primitive is valid JSON, so JSON.parse does not throw.
      // Reading `.packageDirectories` off it yields `undefined` WITHOUT throwing, which
      // would silently fall back to the default and skip onUnparseableConfig: the exact
      // present-but-unusable case that escalation exists to catch. The explicit root-shape
      // guard must route each of these through the same warn + onUnparseableConfig +
      // default-fallback path as invalid JSON.
      const warn = jest.fn();
      const onUnparseableConfig = jest.fn();
      for (const rawRoot of ['[]', '42', '"force-app"', 'true']) {
        warn.mockClear();
        onUnparseableConfig.mockClear();
        (fs.readFileSync as jest.Mock).mockReturnValue(rawRoot);
        expect(getPackageDirectories(WORKSPACE, warn, onUnparseableConfig)).toEqual(['force-app/main/default']);
        expect(onUnparseableConfig).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not read packageDirectories'));
      }
    });

    it('escalates a present-but-null packageDirectories rather than silently defaulting', () => {
      // `null` is the one non-array value that `?? []` folds into `[]`, so without the
      // guard it would default silently with no warn/escalation. A string is covered
      // above; this pins the null value.
      const warn = jest.fn();
      const onUnparseableConfig = jest.fn();
      (fs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify({ packageDirectories: null }));
      expect(getPackageDirectories(WORKSPACE, warn, onUnparseableConfig)).toEqual(['force-app/main/default']);
      expect(onUnparseableConfig).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not read packageDirectories'));
    });

    it('trims accidental leading/trailing whitespace from a declared path', () => {
      // Kept un-trimmed, " force-app" resolves to a non-existent dir and is watched under
      // a dead glob with no warning; trimming makes it resolve to the intended directory.
      mockProjectJson([{ path: ' force-app' }, { path: 'src\t' }]);
      expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app', 'src']);
    });
  });

  describe('isPathInside case folding', () => {
    it.each(['win32', 'darwin'] as const)('is case-insensitive on %s', platform => {
      expect(isPathInside('/Work/Proj', '/work/proj/force-app', platform)).toBe(true);
    });
    // Host path.relative is win32 on Windows and folds case on its own, so linux can't be simulated there.
    (process.platform === 'win32' ? it.skip : it)('is case-sensitive on linux', () => {
      expect(isPathInside('/Work/Proj', '/work/proj/force-app', 'linux')).toBe(false);
    });
    it('getPackageDirectories keeps a differently cased real path on darwin and drops it on linux', () => {
      const original = process.platform;
      mockProjectJson([{ path: 'force-app' }]);
      (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) =>
        p === WORKSPACE ? WORKSPACE.toLowerCase() : p.replace(WORKSPACE, WORKSPACE.toUpperCase())
      );
      try {
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        expect(getPackageDirectories(WORKSPACE)).toEqual(['force-app']);
        if (original !== 'win32') {
          Object.defineProperty(process, 'platform', { value: 'linux' });
          expect(getPackageDirectories(WORKSPACE, undefined)).toEqual([]);
        }
      } finally {
        Object.defineProperty(process, 'platform', { value: original });
      }
    });
  });

  describe('getSourcePaths', () => {
    it('returns one absolute fsPath per package directory that exists on disk', async () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }]);
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({
        fsPaths: [path.join(WORKSPACE, 'nimbus-core'), path.join(WORKSPACE, 'nimbus-sales')]
      });
    });

    it('falls back to force-app/main/default for a conventional single-package project', async () => {
      mockNoProjectJson();
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({ fsPaths: [path.join(WORKSPACE, 'force-app/main/default')] });
    });

    it('skips declared package directories that do not exist on disk', async () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-ghost' }]);
      (fs.existsSync as jest.Mock).mockImplementation((p: string) => !p.endsWith('nimbus-ghost'));
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({ fsPaths: [path.join(WORKSPACE, 'nimbus-core')] });
    });

    it('returns the resolved roots unchanged when none exist, so the deploy surfaces the real error', async () => {
      mockProjectJson([{ path: 'nimbus-core' }]);
      (fs.existsSync as jest.Mock).mockReturnValue(false);
      const files = new VSCodeProjectFiles();
      const result = await files.getSourcePaths();
      expect(result).toEqual({ fsPaths: [path.join(WORKSPACE, 'nimbus-core')] });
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
    it('recurses from the package root to find permissionsets nested under main/default', async () => {
      // Regression guard: a packageDirectories entry is the DX package ROOT (`force-app`),
      // but in source format the metadata lives at `<root>/main/default/permissionsets/`.
      // A shallow `<root>/permissionsets` scan finds nothing for this standard layout and
      // would silently assign zero permission sets; the walk must recurse to find them.
      mockProjectJson([{ path: 'force-app' }]);
      const root = path.join(WORKSPACE, 'force-app');
      mockFsTree({
        [root]: [dir('main')],
        [path.join(root, 'main')]: [dir('default')],
        [path.join(root, 'main', 'default')]: [dir('permissionsets'), dir('classes')],
        [path.join(root, 'main', 'default', 'permissionsets')]: [
          file('Admin.permissionset-meta.xml'),
          file('Viewer.permissionset-meta.xml'),
          file('README.md')
        ],
        [path.join(root, 'main', 'default', 'classes')]: [file('Foo.cls')]
      });
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result.sort()).toEqual(['Admin', 'Viewer']);
    });

    it('aggregates and de-duplicates across multiple package directories', async () => {
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }]);
      const core = path.join(WORKSPACE, 'nimbus-core', 'main', 'default', 'permissionsets');
      const sales = path.join(WORKSPACE, 'nimbus-sales', 'main', 'default', 'permissionsets');
      mockFsTree({
        [path.join(WORKSPACE, 'nimbus-core')]: [dir('main')],
        [path.join(WORKSPACE, 'nimbus-core', 'main')]: [dir('default')],
        [path.join(WORKSPACE, 'nimbus-core', 'main', 'default')]: [dir('permissionsets')],
        [core]: [file('Admin.permissionset-meta.xml'), file('Shared.permissionset-meta.xml')],
        [path.join(WORKSPACE, 'nimbus-sales')]: [dir('main')],
        [path.join(WORKSPACE, 'nimbus-sales', 'main')]: [dir('default')],
        [path.join(WORKSPACE, 'nimbus-sales', 'main', 'default')]: [dir('permissionsets')],
        [sales]: [file('Sales.permissionset-meta.xml'), file('Shared.permissionset-meta.xml')]
      });
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result.sort()).toEqual(['Admin', 'Sales', 'Shared']);
    });

    it('returns [] when no permission set files exist under any package dir', async () => {
      mockNoProjectJson();
      const root = path.join(WORKSPACE, 'force-app/main/default');
      mockFsTree({
        [root]: [dir('classes'), dir('objects')],
        [path.join(root, 'classes')]: [file('Foo.cls')],
        [path.join(root, 'objects')]: [file('Account.object-meta.xml')]
      });
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result).toEqual([]);
    });

    it('skips node_modules, dot-directories, and symlinked directories while walking', async () => {
      // These are pruned so the walk stays bounded and confined: node_modules and
      // dot-dirs never hold project source, and a symlinked dir (isDirectory()===false
      // via withFileTypes) is not followed, so a permset beyond it must NOT be found.
      mockNoProjectJson();
      const root = path.join(WORKSPACE, 'force-app/main/default');
      mockFsTree({
        [root]: [dir('permissionsets'), dir('node_modules'), dir('.git'), symlink('linked')],
        [path.join(root, 'permissionsets')]: [file('Admin.permissionset-meta.xml')],
        // Present in the tree but only reachable by following the pruned entries; if the
        // walk wrongly recursed it would pick up Leaked, so its absence proves the prune.
        [path.join(root, 'node_modules')]: [file('Leaked.permissionset-meta.xml')],
        [path.join(root, '.git')]: [file('Leaked.permissionset-meta.xml')],
        [path.join(root, 'linked')]: [file('Leaked.permissionset-meta.xml')]
      });
      const files = new VSCodeProjectFiles();
      const result = await files.listPermissionSets();
      expect(result).toEqual(['Admin']);
    });

    it('does not forward config problems to the logger (getSourcePaths owns that warning)', async () => {
      // listPermissionSets resolves roots WITHOUT a warn callback so a rejected
      // packageDirectories entry is not double-logged: getSourcePaths already reports
      // it in the same preview. Here `../../secrets` is rejected and the scan falls back
      // to force-app/main/default, but the logger must stay silent about the config
      // problem. (The collision warning is a separate path and is asserted below.)
      const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn(), child: jest.fn() };
      mockProjectJson([{ path: '../../secrets' }]);
      const root = path.join(WORKSPACE, 'force-app/main/default');
      mockFsTree({
        [root]: [dir('permissionsets')],
        [path.join(root, 'permissionsets')]: [file('Admin.permissionset-meta.xml')]
      });
      const files = new VSCodeProjectFiles(logger as any);
      const result = await files.listPermissionSets();
      expect(result).toEqual(['Admin']);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('warns when the same permission set name is found in more than one location', async () => {
      const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn(), child: jest.fn() };
      mockProjectJson([{ path: 'nimbus-core' }, { path: 'nimbus-sales' }]);
      const coreSets = path.join(WORKSPACE, 'nimbus-core', 'main', 'default', 'permissionsets');
      const salesSets = path.join(WORKSPACE, 'nimbus-sales', 'main', 'default', 'permissionsets');
      mockFsTree({
        [path.join(WORKSPACE, 'nimbus-core')]: [dir('main')],
        [path.join(WORKSPACE, 'nimbus-core', 'main')]: [dir('default')],
        [path.join(WORKSPACE, 'nimbus-core', 'main', 'default')]: [dir('permissionsets')],
        [coreSets]: [file('Shared.permissionset-meta.xml')],
        [path.join(WORKSPACE, 'nimbus-sales')]: [dir('main')],
        [path.join(WORKSPACE, 'nimbus-sales', 'main')]: [dir('default')],
        [path.join(WORKSPACE, 'nimbus-sales', 'main', 'default')]: [dir('permissionsets')],
        [salesSets]: [file('Shared.permissionset-meta.xml'), file('Sales.permissionset-meta.xml')]
      });
      const files = new VSCodeProjectFiles(logger as any);
      const result = await files.listPermissionSets();
      expect(result.sort()).toEqual(['Sales', 'Shared']);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('"Shared"'));
    });
  });

  describe('readFile', () => {
    beforeEach(() => {
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => p);
    });

    it('refuses a file outside the workspace', async () => {
      const outside = path.resolve('/etc/passwd');
      await expect(new VSCodeProjectFiles().readFile(outside)).rejects.toThrow('outside the workspace');
      expect(fs.promises.readFile).not.toHaveBeenCalled();
    });

    it('refuses an in-workspace symlink whose real path escapes the workspace', async () => {
      const link = path.join(WORKSPACE, 'force-app', 'evil.txt');
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) =>
        p === link ? path.resolve('/etc/passwd') : p
      );
      await expect(new VSCodeProjectFiles().readFile(link)).rejects.toThrow('outside the workspace');
      expect(fs.promises.readFile).not.toHaveBeenCalled();
    });

    it('refuses a sibling that shares the workspace prefix', async () => {
      await expect(new VSCodeProjectFiles().readFile(`${WORKSPACE}-other${path.sep}a.xml`)).rejects.toThrow(
        'outside the workspace'
      );
    });

    it('refuses on win32 path semantics when the real path is on another drive', async () => {
      jest.isolateModules(() => {
        const win32 = jest.requireActual('path').win32;
        jest.doMock('path', () => win32);
        const fsWin = require('fs');
        const vscodeWin = require('vscode');
        vscodeWin.workspace.workspaceFolders = [{ uri: { fsPath: 'C:\\workspace' } }];
        fsWin.promises.realpath.mockImplementation(async (p: string) => p);
        const { VSCodeProjectFiles: Win } = require('../../src/adapters/vscodeProjectFiles');
        return expect(new Win().readFile('D:\\secrets\\a.xml')).rejects.toThrow('outside the workspace');
      });
    });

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
      await expect(files.readFile(path.join(WORKSPACE, 'nope.xml'))).rejects.toThrow('ENOENT');
    });
  });

  describe('statPath', () => {
    const lstat = (kind: 'file' | 'dir' | 'link', size: number) => ({
      isFile: () => kind === 'file',
      isDirectory: () => kind === 'dir',
      isSymbolicLink: () => kind === 'link',
      size
    });

    it('describes a file', async () => {
      (fs.promises.lstat as jest.Mock).mockResolvedValue(lstat('file', 12));
      expect(await new VSCodeProjectFiles().statPath('/w/a.cls')).toEqual({
        isFile: true,
        isDirectory: false,
        isSymbolicLink: false,
        size: 12
      });
    });

    it('describes a directory', async () => {
      (fs.promises.lstat as jest.Mock).mockResolvedValue(lstat('dir', 64));
      expect(await new VSCodeProjectFiles().statPath('/w/d')).toEqual(
        expect.objectContaining({ isFile: false, isDirectory: true, isSymbolicLink: false })
      );
    });

    it('reports a symlink itself (lstat, not followed)', async () => {
      (fs.promises.lstat as jest.Mock).mockResolvedValue(lstat('link', 9));
      expect(await new VSCodeProjectFiles().statPath('/w/link')).toEqual(
        expect.objectContaining({ isSymbolicLink: true, isFile: false, size: 9 })
      );
      expect(fs.promises.stat).not.toHaveBeenCalled();
    });

    it('resolves undefined for a missing path', async () => {
      (fs.promises.lstat as jest.Mock).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      expect(await new VSCodeProjectFiles().statPath('/w/nope')).toBeUndefined();
    });

    it('rethrows any other error', async () => {
      (fs.promises.lstat as jest.Mock).mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      await expect(new VSCodeProjectFiles().statPath('/w/locked')).rejects.toThrow('EACCES');
    });
  });

  describe('realPath', () => {
    it('returns the resolved real path', async () => {
      (fs.promises.realpath as jest.Mock).mockResolvedValue('/real/big.bin');
      expect(await new VSCodeProjectFiles().realPath('/w/link')).toBe('/real/big.bin');
      expect(fs.promises.realpath).toHaveBeenCalledWith('/w/link');
    });

    it('propagates a resolution failure', async () => {
      (fs.promises.realpath as jest.Mock).mockRejectedValue(new Error('ELOOP'));
      await expect(new VSCodeProjectFiles().realPath('/w/loop')).rejects.toThrow('ELOOP');
    });
  });

  describe('listFiles', () => {
    const D = (name: string, extra: Record<string, boolean> = {}) => ({
      name,
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      ...extra
    });
    const F = (name: string) => ({
      name,
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false
    });
    const L = (name: string) => ({
      name,
      isDirectory: () => false,
      isFile: () => false,
      isSymbolicLink: () => true
    });
    const tree = (t: Record<string, unknown[]>, real: Record<string, string> = {}): void => {
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => real[p] ?? p);
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        const e = t[p];
        if (!e) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return e;
      });
      (fs.promises.stat as jest.Mock).mockImplementation(async (p: string) => ({
        isDirectory: () => p in t,
        isFile: () => !(p in t)
      }));
    };
    const root = path.join(WORKSPACE, 'force-app');

    it('lists files recursively and skips node_modules and .git', async () => {
      tree({
        [root]: [F('a.cls'), D('sub'), D('node_modules'), D('.git')],
        [path.join(root, 'sub')]: [F('b.xml')]
      });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result.sort()).toEqual([path.join(root, 'a.cls'), path.join(root, 'sub', 'b.xml')].sort());
    });

    it.each(['.sfdx', '.sf', 'staticresources'])('skips a %s directory at any depth', async name => {
      tree({
        [root]: [F('a.cls'), D(name), D('sub')],
        [path.join(root, name)]: [F('x.json')],
        [path.join(root, 'sub')]: [F('b.xml'), D(name)],
        [path.join(root, 'sub', name)]: [F('y.json')]
      });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result.sort()).toEqual([path.join(root, 'a.cls'), path.join(root, 'sub', 'b.xml')].sort());
    });

    it('skips *.min.js files but lists other .js files', async () => {
      tree({ [root]: [F('app.min.js'), F('app.js'), F('app.min.js.map')] });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result.sort()).toEqual([path.join(root, 'app.js'), path.join(root, 'app.min.js.map')].sort());
    });

    it('does not follow a symlink whose real path escapes the workspace', async () => {
      const evil = path.join(root, 'evil');
      tree({ [root]: [F('a.cls'), L('evil')], [evil]: [F('secret')] }, { [evil]: path.resolve('/etc') });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result).toEqual([path.join(root, 'a.cls')]);
    });

    it('terminates on a symlink loop', async () => {
      const loop = path.join(root, 'loop');
      tree({ [root]: [F('a.cls'), L('loop')], [loop]: [F('x')] }, { [loop]: root });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result).toEqual([path.join(root, 'a.cls')]);
    });

    it('never reads more than 8 directories at once and keeps a stable order', async () => {
      const dirs = Array.from({ length: 20 }, (_, i) => `d${String(i).padStart(2, '0')}`);
      const t: Record<string, unknown[]> = { [root]: dirs.map(d => D(d)) };
      for (const d of dirs) t[path.join(root, d)] = [F(`${d}.cls`)];
      tree(t);
      let active = 0;
      let peak = 0;
      const waiting: Array<() => void> = [];
      const readdir = (fs.promises.readdir as jest.Mock).getMockImplementation()!;
      // Each read parks until released, so the walk saturates its concurrency limit.
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>(r => waiting.push(r));
        active--;
        return readdir(p);
      });
      const pending = new VSCodeProjectFiles().listFiles([root]);
      let done = false;
      void pending.then(() => {
        done = true;
      });
      while (!done) {
        await new Promise(r => setImmediate(r));
        while (waiting.length > 0) waiting.shift()!();
      }
      const result = await pending;
      expect(result).toEqual(dirs.map(d => path.join(root, d, `${d}.cls`)));
      expect(peak).toBe(8);
    });

    it('stops collecting at the limit, in a deterministic breadth-first, name-sorted order', async () => {
      const readCalls: string[] = [];
      tree({
        [root]: [D('z'), F('b.cls'), D('a'), F('a.cls')],
        [path.join(root, 'a')]: [F('1.xml'), F('2.xml')],
        [path.join(root, 'z')]: [F('3.xml')]
      });
      const inner = (fs.promises.readdir as jest.Mock).getMockImplementation()!;
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        readCalls.push(p);
        return inner(p);
      });
      const all = await new VSCodeProjectFiles().listFiles([root]);
      // Root files first (sorted), then the sorted subdirectories.
      expect(all).toEqual(
        ['a.cls', 'b.cls']
          .map(f => path.join(root, f))
          .concat(
            [
              ['a', '1.xml'],
              ['a', '2.xml'],
              ['z', '3.xml']
            ].map(([d, f]) => path.join(root, d, f))
          )
      );
      readCalls.length = 0;
      const capped = await new VSCodeProjectFiles().listFiles([root], 2);
      expect(capped).toEqual(all.slice(0, 2));
      // The cap was reached on the first level, so no subdirectory is read.
      expect(readCalls).toEqual([root]);
    });

    it('walks objects folders (object and fields) before other directories, so a cap keeps object files', async () => {
      const objects = path.join(root, 'objects');
      tree({
        [root]: [D('classes'), D('objects')],
        [path.join(root, 'classes')]: [F('A.cls'), F('B.cls'), F('C.cls')],
        [objects]: [D('Account__c')],
        [path.join(objects, 'Account__c')]: [F('Account__c.object-meta.xml'), D('fields'), D('listViews')],
        [path.join(objects, 'Account__c', 'fields')]: [F('X__c.field-meta.xml')],
        [path.join(objects, 'Account__c', 'listViews')]: [F('All.listView-meta.xml')]
      });
      const capped = await new VSCodeProjectFiles().listFiles([root], 2);
      expect(capped).toEqual([
        path.join(objects, 'Account__c', 'Account__c.object-meta.xml'),
        path.join(objects, 'Account__c', 'fields', 'X__c.field-meta.xml')
      ]);
      const all = await new VSCodeProjectFiles().listFiles([root]);
      expect(all).toHaveLength(6);
    });

    it('lists a non-object file inside an objects folder after the other directories, like the seed scan ranks it', async () => {
      const objects = path.join(root, 'objects');
      tree({
        [root]: [D('classes'), D('objects')],
        [path.join(root, 'classes')]: [F('A.cls')],
        [objects]: [D('Account__c')],
        [path.join(objects, 'Account__c')]: [F('Account__c.object-meta.xml'), F('Helper.cls')]
      });
      const metaFile = path.join(objects, 'Account__c', 'Account__c.object-meta.xml');
      const capped = await new VSCodeProjectFiles().listFiles([root], 2);
      expect(capped).toEqual([metaFile, path.join(root, 'classes', 'A.cls')]);
      const all = await new VSCodeProjectFiles().listFiles([root]);
      expect(all).toEqual([
        metaFile,
        path.join(root, 'classes', 'A.cls'),
        path.join(objects, 'Account__c', 'Helper.cls')
      ]);
    });

    it('does not read a symlinked directory whose real path was already visited', async () => {
      const loop = path.join(root, 'loop');
      tree({ [root]: [F('a.cls'), L('loop')], [loop]: [F('x')] }, { [loop]: root });
      const reads: string[] = [];
      const inner = (fs.promises.readdir as jest.Mock).getMockImplementation()!;
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        reads.push(p);
        return inner(p);
      });
      await new VSCodeProjectFiles().listFiles([root]);
      expect(reads).toEqual([root]);
    });

    it('reads no further directory batch once the limit is reached', async () => {
      const dirs = Array.from({ length: 20 }, (_, i) => `d${String(i).padStart(2, '0')}`);
      const t: Record<string, unknown[]> = { [root]: dirs.map(d => D(d)) };
      for (const d of dirs) t[path.join(root, d)] = [F(`${d}.cls`)];
      tree(t);
      const reads: string[] = [];
      const inner = (fs.promises.readdir as jest.Mock).getMockImplementation()!;
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        reads.push(p);
        return inner(p);
      });
      const result = await new VSCodeProjectFiles().listFiles([root], 3);
      expect(result).toEqual(dirs.slice(0, 3).map(d => path.join(root, d, `${d}.cls`)));
      // root + the first batch of 8; the remaining 12 directories are never read.
      expect(reads).toHaveLength(1 + 8);
    });

    it('warns and lists nothing when the workspace root cannot be resolved', async () => {
      const logger = { warn: jest.fn() } as any;
      tree({ [root]: [F('a.cls')] });
      (fs.promises.realpath as jest.Mock).mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      expect(await new VSCodeProjectFiles(logger).listFiles([root])).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('workspace root'));
    });

    it('warns on an unreadable directory that is not ENOENT', async () => {
      const logger = { warn: jest.fn() } as any;
      tree({ [root]: [D('locked'), F('a.cls')] });
      const inner = (fs.promises.readdir as jest.Mock).getMockImplementation()!;
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        if (p === path.join(root, 'locked')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return inner(p);
      });
      expect(await new VSCodeProjectFiles(logger).listFiles([root])).toEqual([path.join(root, 'a.cls')]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('locked'));
    });

    it('skips an unreadable directory', async () => {
      tree({ [root]: [D('gone'), F('a.cls')] });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result).toEqual([path.join(root, 'a.cls')]);
    });
  });

  describe('IProjectFiles contract', () => {
    const dirent = (name: string, kind: 'file' | 'dir' | 'link') => ({
      name,
      isDirectory: () => kind === 'dir',
      isFile: () => kind === 'file',
      isSymbolicLink: () => kind === 'link'
    });
    const mockTree = (t: Record<string, unknown[]>, real: Record<string, string> = {}): void => {
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => real[p] ?? p);
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        if (!t[p]) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return t[p];
      });
      (fs.promises.stat as jest.Mock).mockImplementation(async (p: string) => ({
        isDirectory: () => p in t,
        isFile: () => !(p in t)
      }));
    };

    it('refuses a symlink that escapes the workspace and keeps the files next to it', async () => {
      const root = path.join(WORKSPACE, 'force-app');
      const outside = path.resolve('/outside');
      mockTree(
        { [root]: [dirent('a.cls', 'file'), dirent('evil', 'link')], [path.join(root, 'evil')]: [dirent('s', 'file')] },
        { [path.join(root, 'evil')]: outside }
      );
      const files: IProjectFiles = new VSCodeProjectFiles();
      expect(await files.listFiles!([root])).toEqual([path.join(root, 'a.cls')]);
    });

    it('lists nothing for a root outside the workspace', async () => {
      const outsideRoot = path.resolve('/elsewhere');
      mockTree({ [outsideRoot]: [dirent('x.cls', 'file')] });
      expect(await new VSCodeProjectFiles().listFiles([outsideRoot])).toEqual([]);
    });

    it('lists only files, never directories or skipped folders, as absolute paths', async () => {
      const root = path.join(WORKSPACE, 'force-app');
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => p);
      (fs.promises.readdir as jest.Mock).mockImplementation(async (p: string) => {
        if (p === root) {
          return [
            { name: 'a.cls', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
            { name: 'sub', isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
            { name: 'node_modules', isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
            { name: '.git', isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false }
          ];
        }
        return [];
      });
      const result = await new VSCodeProjectFiles().listFiles([root]);
      expect(result).toEqual([path.join(root, 'a.cls')]);
      expect(result.every(p => path.isAbsolute(p))).toBe(true);
    });
  });

  describe('writeFile', () => {
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const dirStat = { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
    const fileStat = { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true };
    const linkStat = { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
    const target = path.join(WORKSPACE, '.seed-plan', 'Account.json');
    const logger = () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }) as any;
    const sleep = jest.fn().mockResolvedValue(undefined);
    const make = (platform: NodeJS.Platform = 'linux', l = logger()) => ({
      l,
      files: new VSCodeProjectFiles(l, { platform, sleep })
    });

    beforeEach(() => {
      sleep.mockClear();
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => p);
      // Dirs exist; the final path does not.
      (fs.promises.lstat as jest.Mock).mockImplementation(async (p: string) => {
        if (p === target) throw enoent();
        return dirStat;
      });
      (fs.promises.mkdir as jest.Mock).mockResolvedValue(undefined);
      (fs.promises.writeFile as jest.Mock).mockResolvedValue(undefined);
      (fs.promises.rename as jest.Mock).mockResolvedValue(undefined);
      (fs.promises.rm as jest.Mock).mockResolvedValue(undefined);
    });

    it('creates dir 0o700 (not recursive), writes temp 0o600 with wx, then renames into place', async () => {
      await make().files.writeFile(target, '{}');
      expect(fs.promises.mkdir).toHaveBeenCalledWith(path.dirname(target), { mode: 0o700 });
      const [temp, , opts] = (fs.promises.writeFile as jest.Mock).mock.calls[0];
      expect(path.dirname(temp)).toBe(path.dirname(target));
      expect(temp).toMatch(/\.tmp$/);
      expect(opts).toEqual({ encoding: 'utf-8', flag: 'wx', mode: 0o600 });
      expect(fs.promises.rename).toHaveBeenCalledWith(temp, target);
    });

    it('rejects a path outside the workspace and warns', async () => {
      const { l, files } = make();
      await expect(files.writeFile(path.resolve('/etc/passwd'), 'x')).rejects.toThrow('outside the workspace');
      expect(fs.promises.mkdir).not.toHaveBeenCalled();
      expect(fs.promises.writeFile).not.toHaveBeenCalled();
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('lexical-containment'));
    });

    it('accepts a target under the real path of a workspace folder opened through a symlink', async () => {
      const real = path.resolve('/real-ws');
      const realTarget = path.join(real, '.seed-plan', 'Account.json');
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => (p === WORKSPACE ? real : p));
      (fs.promises.lstat as jest.Mock).mockImplementation(async (p: string) => {
        if (p === realTarget) throw enoent();
        return dirStat;
      });
      await make().files.writeFile(realTarget, '{}');
      expect(fs.promises.rename).toHaveBeenCalledWith(expect.stringMatching(/\.tmp$/), realTarget);
    });

    it('still rejects a path outside both the typed and the real workspace path', async () => {
      const real = path.resolve('/real-ws');
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => (p === WORKSPACE ? real : p));
      await expect(make().files.writeFile(path.resolve('/real-ws-evil/x.json'), 'x')).rejects.toThrow(
        'outside the workspace'
      );
    });

    it('rejects a sibling-prefix path', async () => {
      await expect(make().files.writeFile(`${WORKSPACE}-evil/x.json`, 'x')).rejects.toThrow('outside the workspace');
    });

    it('rejects a .. escape', async () => {
      await expect(make().files.writeFile(path.join(WORKSPACE, '..', 'etc', 'x'), 'x')).rejects.toThrow(
        'outside the workspace'
      );
      expect(fs.promises.mkdir).not.toHaveBeenCalled();
    });

    it('rejects when no workspace folder is open', async () => {
      (vscode.workspace as any).workspaceFolders = undefined;
      await expect(make().files.writeFile(target, 'x')).rejects.toThrow('outside the workspace');
    });

    it('rejects a symlinked existing ancestor that resolves outside, before mkdir', async () => {
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) =>
        p === path.dirname(target) ? path.resolve('/outside') : p
      );
      const { l, files } = make();
      await expect(files.writeFile(target, 'x')).rejects.toThrow('resolves outside');
      expect(fs.promises.mkdir).not.toHaveBeenCalled();
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('ancestor-realpath-containment'));
    });

    it('rejects a symlinked parent dir even if it stays inside the workspace', async () => {
      (fs.promises.lstat as jest.Mock).mockImplementation(async (p: string) => {
        if (p === target) throw enoent();
        return p === path.dirname(target) ? linkStat : dirStat;
      });
      await expect(make().files.writeFile(target, 'x')).rejects.toThrow('symlink');
      expect(fs.promises.writeFile).not.toHaveBeenCalled();
    });

    it('does not follow a symlink at the final path, and cleans up the temp', async () => {
      (fs.promises.lstat as jest.Mock).mockImplementation(async (p: string) => (p === target ? linkStat : dirStat));
      const { l, files } = make();
      await expect(files.writeFile(target, 'x')).rejects.toThrow('not a regular file');
      expect(fs.promises.rename).not.toHaveBeenCalled();
      expect(fs.promises.rm).toHaveBeenCalled();
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('final-path-not-regular-file'));
    });

    it('replaces an existing regular file', async () => {
      (fs.promises.lstat as jest.Mock).mockImplementation(async (p: string) => (p === target ? fileStat : dirStat));
      await make().files.writeFile(target, 'x');
      expect(fs.promises.rename).toHaveBeenCalledTimes(1);
    });

    it('refuses when the parent is swapped to an outside symlink just before rename', async () => {
      let calls = 0;
      (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => {
        if (p === path.dirname(target) && ++calls >= 3) return path.resolve('/outside');
        return p;
      });
      const { l, files } = make();
      await expect(files.writeFile(target, 'x')).rejects.toThrow('resolves outside');
      expect(fs.promises.rename).not.toHaveBeenCalled();
      expect(fs.promises.rm).toHaveBeenCalled();
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('before-rename'));
    });

    it.each(['EPERM', 'EBUSY', 'EACCES'])('retries rename after %s then succeeds', async code => {
      (fs.promises.rename as jest.Mock)
        .mockRejectedValueOnce(Object.assign(new Error(code), { code }))
        .mockResolvedValueOnce(undefined);
      const { l, files } = make();
      await files.writeFile(target, 'x');
      expect(fs.promises.rename).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledWith(50);
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining(code));
    });

    it('keeps retrying with a growing wait while the file stays locked, then succeeds', async () => {
      const locked = Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      (fs.promises.rename as jest.Mock)
        .mockRejectedValueOnce(locked)
        .mockRejectedValueOnce(locked)
        .mockRejectedValueOnce(locked)
        .mockResolvedValueOnce(undefined);
      await make().files.writeFile(target, 'x');
      expect(fs.promises.rename).toHaveBeenCalledTimes(4);
      expect((sleep as jest.Mock).mock.calls.map(c => c[0])).toEqual([50, 100, 200]);
    });

    it.each(['EPERM', 'EBUSY', 'EACCES'])(
      'surfaces a %s failure that outlasts every retry and cleans up',
      async code => {
        (fs.promises.rename as jest.Mock).mockRejectedValue(Object.assign(new Error(code), { code }));
        await expect(make().files.writeFile(target, 'x')).rejects.toThrow(code);
        expect(fs.promises.rename).toHaveBeenCalledTimes(5);
        expect(fs.promises.rm).toHaveBeenCalled();
      }
    );

    it('does not retry other rename errors', async () => {
      (fs.promises.rename as jest.Mock).mockRejectedValue(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
      await expect(make().files.writeFile(target, 'x')).rejects.toThrow('ENOSPC');
      expect(fs.promises.rename).toHaveBeenCalledTimes(1);
    });

    it('creates missing folders one level at a time below the root, never recursively', async () => {
      const deep = path.join(WORKSPACE, 'a', 'b', 'c.json');
      (fs.promises.lstat as jest.Mock).mockImplementation(async (p: string) => {
        if (p === deep) throw enoent();
        return dirStat;
      });
      await make().files.writeFile(deep, 'x');
      const calls = (fs.promises.mkdir as jest.Mock).mock.calls;
      expect(calls).toEqual([
        [path.join(WORKSPACE, 'a'), { mode: 0o700 }],
        [path.join(WORKSPACE, 'a', 'b'), { mode: 0o700 }]
      ]);
    });

    it('tolerates a folder created by someone else meanwhile (EEXIST)', async () => {
      (fs.promises.mkdir as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('EEXIST'), { code: 'EEXIST' }));
      await make().files.writeFile(target, 'x');
      expect(fs.promises.rename).toHaveBeenCalled();
    });

    it('surfaces another mkdir failure', async () => {
      (fs.promises.mkdir as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      await expect(make().files.writeFile(target, 'x')).rejects.toThrow('EACCES');
      expect(fs.promises.writeFile).not.toHaveBeenCalled();
    });

    it('omits the forced modes when forceModes is false', async () => {
      await new VSCodeProjectFiles(logger(), { platform: 'linux', sleep, forceModes: false }).writeFile(target, '{}');
      expect(fs.promises.mkdir).toHaveBeenCalledWith(path.dirname(target), undefined);
      expect((fs.promises.writeFile as jest.Mock).mock.calls[0][2]).toEqual({
        encoding: 'utf-8',
        flag: 'wx',
        mode: undefined
      });
    });

    it('refuses a path inside a second workspace folder (only the project root qualifies)', async () => {
      const other = path.resolve('/other-folder');
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: WORKSPACE } }, { uri: { fsPath: other } }];
      const { l, files } = make();
      await expect(files.writeFile(path.join(other, '.seed-plan', 'A.json'), 'x')).rejects.toThrow(
        'outside the workspace'
      );
      expect(fs.promises.mkdir).not.toHaveBeenCalled();
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('lexical-containment'));
    });

    it('creates folders with backslash separators under win32 path semantics', async () => {
      let files: IProjectFiles;
      let fsWin: any;
      jest.isolateModules(() => {
        const win32 = jest.requireActual('path').win32;
        jest.doMock('path', () => win32);
        fsWin = require('fs');
        require('vscode').workspace.workspaceFolders = [{ uri: { fsPath: 'C:\\workspace' } }];
        const { VSCodeProjectFiles: Win } = require('../../src/adapters/vscodeProjectFiles');
        files = new Win(undefined, { platform: 'win32', sleep });
      });
      fsWin.promises.realpath.mockImplementation(async (p: string) => p);
      fsWin.promises.lstat.mockImplementation(async (p: string) => {
        if (p.endsWith('A.json')) throw enoent();
        return dirStat;
      });
      fsWin.promises.mkdir.mockResolvedValue(undefined);
      fsWin.promises.writeFile.mockResolvedValue(undefined);
      fsWin.promises.rename.mockResolvedValue(undefined);
      fsWin.promises.rm.mockResolvedValue(undefined);
      await files!.writeFile!('c:/workspace/.SEED-PLAN\\sub/A.json', 'x');
      expect(fsWin.promises.mkdir.mock.calls.map((c: unknown[]) => c[0])).toEqual([
        'C:\\workspace\\.SEED-PLAN',
        'C:\\workspace\\.SEED-PLAN\\sub'
      ]);
    });

    describe('exclusive', () => {
      it('creates the final path directly with wx (no temp, no rename)', async () => {
        await make().files.writeFile(target, '*\n', { exclusive: true });
        expect(fs.promises.writeFile).toHaveBeenCalledTimes(1);
        const [written, , opts] = (fs.promises.writeFile as jest.Mock).mock.calls[0];
        expect(written).toBe(target);
        expect(opts).toEqual({ encoding: 'utf-8', flag: 'wx', mode: 0o600 });
        expect(fs.promises.rename).not.toHaveBeenCalled();
      });

      it('rejects with EEXIST when the file exists', async () => {
        (fs.promises.writeFile as jest.Mock).mockRejectedValueOnce(
          Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
        );
        await expect(make().files.writeFile(target, 'x', { exclusive: true })).rejects.toMatchObject({
          code: 'EEXIST'
        });
      });
    });

    describe('case-different realpath', () => {
      const upper = (p: string) => (p === path.dirname(target) ? p.toUpperCase() : p);
      beforeEach(() => {
        (fs.promises.realpath as jest.Mock).mockImplementation(async (p: string) => upper(p));
      });

      it.each(['win32', 'darwin'] as const)('is accepted on %s', async platform => {
        await make(platform).files.writeFile(target, 'x');
        expect(fs.promises.rename).toHaveBeenCalled();
      });

      it('is refused on linux with a warning', async () => {
        const { l, files } = make('linux');
        await expect(files.writeFile(target, 'x')).rejects.toThrow();
        expect(fs.promises.rename).not.toHaveBeenCalled();
        expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('check:'));
      });
    });

    it('propagates a write failure and cleans up the temp file', async () => {
      (fs.promises.writeFile as jest.Mock).mockRejectedValueOnce(new Error('EACCES'));
      await expect(make().files.writeFile(path.join(WORKSPACE, 'x.json'), '{}')).rejects.toThrow('EACCES');
      expect(fs.promises.rm).toHaveBeenCalled();
    });
  });

  describe('statPath', () => {
    const stats = (o: { file?: boolean; dir?: boolean; link?: boolean }) => ({
      isFile: () => !!o.file,
      isDirectory: () => !!o.dir,
      isSymbolicLink: () => !!o.link,
      size: 7
    });

    it('maps lstat results without following symlinks', async () => {
      (fs.promises.lstat as jest.Mock).mockResolvedValueOnce(stats({ link: true }));
      expect(await new VSCodeProjectFiles().statPath('/x')).toEqual({
        isFile: false,
        isDirectory: false,
        isSymbolicLink: true,
        size: 7
      });
    });

    it('returns undefined for ENOENT and rethrows other errors', async () => {
      (fs.promises.lstat as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ENOENT' }));
      expect(await new VSCodeProjectFiles().statPath('/x')).toBeUndefined();
      (fs.promises.lstat as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'EACCES' }));
      await expect(new VSCodeProjectFiles().statPath('/x')).rejects.toThrow('x');
    });
  });

  it('tells the SDK the seed plan folder name through seedPlanDir', () => {
    expect(new VSCodeProjectFiles().seedPlanDir).toBe('.seed-plan');
  });

  describe('getProjectRoot', () => {
    it('is the first workspace folder (never above the workspace)', async () => {
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: WORKSPACE } }, { uri: { fsPath: '/other' } }];
      expect(await new VSCodeProjectFiles().getProjectRoot()).toBe(WORKSPACE);
    });

    it('is undefined with no workspace folder', async () => {
      (vscode.workspace as any).workspaceFolders = undefined;
      expect(await new VSCodeProjectFiles().getProjectRoot()).toBeUndefined();
    });
  });

  describe('realPath', () => {
    it('resolves through fs.promises.realpath', async () => {
      (fs.promises.realpath as jest.Mock).mockResolvedValueOnce('/real');
      expect(await new VSCodeProjectFiles().realPath('/x')).toBe('/real');
    });
  });
});

describe('isPathInside', () => {
  describe('win32 rules (run from any host)', () => {
    const inside = (root: string, file: string): boolean => isPathInside(root, file, 'win32', path.win32);

    it('ignores drive-letter and name case', () => {
      expect(inside('C:\\proj', 'c:\\Proj\\x.cls')).toBe(true);
      expect(inside('c:\\PROJ\\force-app', 'C:\\proj\\Force-App\\classes\\A.cls')).toBe(true);
    });

    it('handles trailing and mixed separators', () => {
      expect(inside('C:\\proj\\', 'C:\\proj\\x.cls')).toBe(true);
      expect(inside('C:\\proj\\force-app', 'C:/proj/force-app/classes/A.cls')).toBe(true);
      expect(inside('C:/proj/force-app', 'C:\\proj\\force-app\\classes\\A.cls')).toBe(true);
    });

    it('accepts the root itself and a drive root', () => {
      expect(inside('C:\\proj', 'C:\\proj')).toBe(true);
      expect(inside('C:\\', 'C:\\proj\\x.cls')).toBe(true);
    });

    it('rejects siblings sharing a prefix, parents, dotdot escapes, other drives and UNC', () => {
      expect(inside('C:\\proj', 'C:\\proj-other\\x.cls')).toBe(false);
      expect(inside('C:\\proj', 'C:\\x.cls')).toBe(false);
      expect(inside('C:\\proj', 'C:/proj/../other/x.cls')).toBe(false);
      expect(inside('C:\\proj', 'D:\\proj\\x.cls')).toBe(false);
      expect(inside('C:\\proj', '\\\\server\\share\\proj\\x.cls')).toBe(false);
    });

    it('keeps names that merely start with two dots', () => {
      expect(inside('C:\\proj', 'C:\\proj\\..hidden\\x.cls')).toBe(true);
    });
  });

  describe('posix rules (run from any host)', () => {
    const inside = (root: string, file: string): boolean => isPathInside(root, file, 'linux', path.posix);

    it('is case-sensitive', () => {
      expect(inside('/proj', '/Proj/x.cls')).toBe(false);
      expect(inside('/proj', '/proj/x.cls')).toBe(true);
    });

    it('handles trailing separators, the root itself and the filesystem root', () => {
      expect(inside('/proj/', '/proj/x.cls')).toBe(true);
      expect(inside('/proj', '/proj')).toBe(true);
      expect(inside('/', '/proj/x.cls')).toBe(true);
    });

    it('rejects sibling prefixes and escapes', () => {
      expect(inside('/proj', '/proj-other/x.cls')).toBe(false);
      expect(inside('/proj', '/proj/../other/x.cls')).toBe(false);
    });

    it('treats a backslash as an ordinary character', () => {
      expect(inside('/proj', '/proj/a\\b.cls')).toBe(true);
      expect(inside('/proj', '/proj\\x.cls')).toBe(false);
    });
  });
});
