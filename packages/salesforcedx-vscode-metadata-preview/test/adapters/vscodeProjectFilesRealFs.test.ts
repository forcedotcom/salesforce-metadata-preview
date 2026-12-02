import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { VSCodeProjectFiles } from '../../src/adapters/vscodeProjectFiles';

/** Directory symlink (junction on Windows, which needs no privilege). False when the OS refuses (EPERM): the test then skips. */
const tryLink = (target: string, link: string): boolean => {
  try {
    fs.symlinkSync(target, link, 'junction');
    return true;
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  }
};

// Real filesystem, no fs mocking (the sibling vscodeProjectFiles.test.ts mocks `fs` file-wide).
describe('VSCodeProjectFiles.writeFile on a real temp dir', () => {
  let root: string;
  const leftovers = (dir: string) => fs.readdirSync(dir).filter(n => n.endsWith('.tmp'));

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-')));
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: root } }];
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('writes the content (creating folders), with mode 0o600 and no leftover temp file', async () => {
    const target = path.join(root, '.seed-plan', 'Account.json');
    await new VSCodeProjectFiles().writeFile(target, '{"a":1}');
    expect(fs.readFileSync(target, 'utf8')).toBe('{"a":1}');
    if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(target))).toEqual(['Account.json']);
  });

  it('overwrites an existing file atomically', async () => {
    const target = path.join(root, 'a.json');
    const files = new VSCodeProjectFiles();
    await files.writeFile(target, 'one');
    await files.writeFile(target, 'two');
    expect(fs.readFileSync(target, 'utf8')).toBe('two');
    expect(fs.readdirSync(root)).toEqual(['a.json']);
  });

  it('leaves no temp file after a forced failure (final path is a directory)', async () => {
    const target = path.join(root, 'blocked');
    fs.mkdirSync(target);
    await expect(new VSCodeProjectFiles().writeFile(target, 'x')).rejects.toThrow();
    expect(leftovers(root)).toEqual([]);
    expect(fs.readdirSync(root)).toEqual(['blocked']);
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  it('accepts a workspace folder opened through a symlink (root itself may be a symlink)', async () => {
    const link = path.join(os.tmpdir(), `vscode-pf-link-${process.pid}-${Date.now()}`);
    if (!tryLink(root, link)) return;
    try {
      // The folder is opened by its symlink path; the target is built from the real path, as the SDK does. Native realpath, like the adapter (fs.promises.realpath), expands Windows 8.3 names.
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: link } }];
      const target = path.join(fs.realpathSync.native(link), '.seed-plan', 'Account.json');
      await new VSCodeProjectFiles().writeFile(target, '{"a":1}');
      expect(fs.readFileSync(path.join(root, '.seed-plan', 'Account.json'), 'utf8')).toBe('{"a":1}');
    } finally {
      fs.rmSync(link, { force: true });
    }
  });

  it('still refuses a symlinked directory below a symlinked workspace root', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-out-')));
    const link = path.join(os.tmpdir(), `vscode-pf-link2-${process.pid}-${Date.now()}`);
    if (!tryLink(root, link)) return;
    try {
      if (!tryLink(outside, path.join(root, '.seed-plan'))) return;
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: link } }];
      const target = path.join(fs.realpathSync.native(link), '.seed-plan', 'Account.json');
      await expect(new VSCodeProjectFiles().writeFile(target, 'x')).rejects.toThrow();
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses when an ancestor directory is a symlink to outside the workspace', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-out2-')));
    try {
      if (!tryLink(outside, path.join(root, 'linked'))) return;
      const target = path.join(root, 'linked', 'sub', 'Account.json');
      await expect(new VSCodeProjectFiles().writeFile(target, 'x')).rejects.toThrow();
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses an exclusive write through a symlinked ancestor too', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-out3-')));
    try {
      if (!tryLink(outside, path.join(root, 'linked'))) return;
      const target = path.join(root, 'linked', '.gitignore');
      await expect(new VSCodeProjectFiles().writeFile(target, '*\n', { exclusive: true })).rejects.toThrow();
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('exclusive creates the file once and rejects EEXIST without clobbering', async () => {
    const target = path.join(root, '.seed-plan', '.gitignore');
    const files = new VSCodeProjectFiles();
    await files.writeFile(target, '*\n', { exclusive: true });
    await expect(files.writeFile(target, 'other', { exclusive: true })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(fs.readFileSync(target, 'utf8')).toBe('*\n');
  });

  describe('parent directory swapped for a symlink between the check and the temp write', () => {
    afterEach(() => jest.restoreAllMocks());

    it('removes the temp file, rejects, and leaves nothing outside the root', async () => {
      const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-race-')));
      try {
        const dir = path.join(root, '.seed-plan');
        const target = path.join(dir, 'Account.json');
        const realWrite = fs.promises.writeFile.bind(fs.promises);
        let linked = false;
        // The directory check has passed; swap the folder for a link to `outside` just before the temp write.
        jest.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, ...rest) => {
          if (!linked && String(file).endsWith('.tmp')) {
            fs.renameSync(dir, `${dir}.real`);
            linked = tryLink(outside, dir);
            if (!linked) fs.renameSync(`${dir}.real`, dir); // OS refused the link: the test then skips
          }
          return realWrite(file, ...(rest as [any]));
        });
        const outcome = await new VSCodeProjectFiles().writeFile(target, 'x').then(
          () => 'written',
          () => 'rejected'
        );
        if (!linked) return;
        expect(outcome).toBe('rejected');
        expect(fs.readdirSync(outside)).toEqual([]);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    // O_NOFOLLOW is undefined on Windows; there only the re-verify guards the write.
    (fs.constants.O_NOFOLLOW === undefined ? it.skip : it)('opens the temp file with O_NOFOLLOW', async () => {
      const spy = jest.spyOn(fs.promises, 'writeFile');
      await new VSCodeProjectFiles().writeFile(path.join(root, 'a.json'), 'x');
      const flag = spy.mock.calls.find(c => String(c[0]).endsWith('.tmp'))?.[2] as { flag: number };
      expect(flag.flag & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
      expect(flag.flag & fs.constants.O_EXCL).toBe(fs.constants.O_EXCL);
    });
  });

  it('refuses a path in a second workspace folder', async () => {
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-other-')));
    try {
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: root } }, { uri: { fsPath: other } }];
      await expect(new VSCodeProjectFiles().writeFile(path.join(other, 'x.json'), 'x')).rejects.toThrow();
      expect(fs.readdirSync(other)).toEqual([]);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});
