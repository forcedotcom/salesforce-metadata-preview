import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ILogger, acquireSeedLock, readSeedPlanFile, writeSeedPlanFile } from '@salesforce/metadata-preview-core';
import { VSCodeProjectFiles } from '../../src/adapters/vscodeProjectFiles';
import { SEED_PLAN_DIR } from '../../src/seedPlanPath';

/** The lock file name the core step uses (core does not export it). */
const SEED_LOCK_FILE = '.seed-lock.json';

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

describe('VSCodeProjectFiles.readFile with maxBytes on a real temp dir', () => {
  let root: string;
  const files = () => new VSCodeProjectFiles();

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-read-')));
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: root } }];
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('reads a file as before when no cap is given', async () => {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'x'.repeat(100));
    expect(await files().readFile(file)).toBe('x'.repeat(100));
  });

  it('reads a file at or under the cap, UTF-8 intact', async () => {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'h\u00e9llo');
    const size = Buffer.byteLength('h\u00e9llo');
    expect(await files().readFile(file, { maxBytes: size })).toBe('h\u00e9llo');
    expect(await files().readFile(file, { maxBytes: size + 100 })).toBe('h\u00e9llo');
    fs.writeFileSync(path.join(root, 'empty.txt'), '');
    expect(await files().readFile(path.join(root, 'empty.txt'), { maxBytes: 0 })).toBe('');
  });

  it('rejects a file over the cap', async () => {
    const file = path.join(root, 'big.txt');
    fs.writeFileSync(file, 'x'.repeat(11));
    await expect(files().readFile(file, { maxBytes: 10 })).rejects.toThrow('over 10 bytes');
  });

  it('rejects a path that is not a regular file', async () => {
    const dir = path.join(root, 'folder');
    fs.mkdirSync(dir);
    await expect(files().readFile(dir, { maxBytes: 10 })).rejects.toThrow();
  });

  it('closes the file handle on success and on rejection', async () => {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'x'.repeat(11));
    const close = jest.fn();
    const open = fs.promises.open.bind(fs.promises);
    const spy = jest.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      const realClose = handle.close.bind(handle);
      handle.close = async () => {
        close();
        await realClose();
      };
      return handle;
    });
    try {
      await expect(files().readFile(file, { maxBytes: 5 })).rejects.toThrow();
      await files().readFile(file, { maxBytes: 50 });
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('still refuses a file outside the workspace, with or without a cap', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-out-')));
    try {
      fs.writeFileSync(path.join(outside, 's.txt'), 'secret');
      await expect(files().readFile(path.join(outside, 's.txt'), { maxBytes: 100 })).rejects.toThrow(
        'outside the workspace'
      );
      await expect(files().readFile(path.join(outside, 's.txt'))).rejects.toThrow('outside the workspace');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('VSCodeProjectFiles.deleteFile on a real temp dir', () => {
  let root: string;
  let outside: string;
  const files = () => new VSCodeProjectFiles(undefined, { sleep: async () => undefined });
  const plan = (name = 'account.json') => path.join(root, '.seed-plan', name);

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-del-')));
    outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-del-out-')));
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: root } }];
    fs.mkdirSync(path.join(root, '.seed-plan'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('deletes a plan file and nothing else', async () => {
    fs.writeFileSync(plan(), '{}');
    fs.writeFileSync(plan('lead.json'), '{}');
    fs.writeFileSync(plan('.gitignore'), '*\n');
    await files().deleteFile(plan());
    expect(fs.readdirSync(path.join(root, '.seed-plan')).sort()).toEqual(['.gitignore', 'lead.json']);
  });

  it('accepts a plan file in the folder the host gives as seedPlanDir (guards against drift)', async () => {
    const dir = path.join(root, SEED_PLAN_DIR);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'account.json'), '{}');
    await files().deleteFile(path.join(dir, 'account.json'));
    expect(fs.existsSync(path.join(dir, 'account.json'))).toBe(false);
  });

  it("creates the seed lock exclusively and deletes only that file (the core step's lock file name)", async () => {
    const lock = path.join(root, SEED_PLAN_DIR, SEED_LOCK_FILE);
    fs.writeFileSync(plan(), '{}');
    await files().writeFile(lock, '{"startedAt":1}', { exclusive: true });
    await expect(files().writeFile(lock, '{"startedAt":2}', { exclusive: true })).rejects.toMatchObject({
      code: 'EEXIST'
    });
    expect(fs.readFileSync(lock, 'utf8')).toBe('{"startedAt":1}');
    await files().deleteFile(lock);
    expect(fs.readdirSync(path.join(root, SEED_PLAN_DIR))).toEqual(['account.json']);
    await expect(files().deleteFile(lock)).resolves.toBeUndefined();
  });

  it('is not an error when the file or the .seed-plan folder is missing', async () => {
    await expect(files().deleteFile(plan())).resolves.toBeUndefined();
    fs.rmSync(path.join(root, '.seed-plan'), { recursive: true });
    await expect(files().deleteFile(plan())).resolves.toBeUndefined();
  });

  it('refuses a file whose folder is not named .seed-plan', async () => {
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'account.json'), '{}');
    await expect(files().deleteFile(path.join(other, 'account.json'))).rejects.toThrow('Refused to delete');
    expect(fs.existsSync(path.join(other, 'account.json'))).toBe(true);
  });

  it('refuses a file that is not .json', async () => {
    fs.writeFileSync(plan('notes.txt'), 'x');
    await expect(files().deleteFile(plan('notes.txt'))).rejects.toThrow('Refused to delete');
    expect(fs.existsSync(plan('notes.txt'))).toBe(true);
  });

  it('refuses a directory named like a plan file', async () => {
    fs.mkdirSync(plan('dir.json'));
    await expect(files().deleteFile(plan('dir.json'))).rejects.toThrow('not a regular file');
    expect(fs.statSync(plan('dir.json')).isDirectory()).toBe(true);
  });

  it('refuses a symlink named like a plan file and leaves its target', async () => {
    const target = path.join(root, 'keep.txt');
    fs.writeFileSync(target, 'keep');
    try {
      fs.symlinkSync(target, plan('link.json'), 'file');
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    await expect(files().deleteFile(plan('link.json'))).rejects.toThrow('not a regular file');
    expect(fs.readFileSync(target, 'utf8')).toBe('keep');
    expect(fs.lstatSync(plan('link.json')).isSymbolicLink()).toBe(true);
  });

  it('refuses a .seed-plan folder that is a symlink out of the workspace', async () => {
    fs.rmSync(path.join(root, '.seed-plan'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'real'));
    fs.writeFileSync(path.join(outside, 'real', 'account.json'), '{}');
    if (!tryLink(path.join(outside, 'real'), path.join(root, '.seed-plan'))) return;
    await expect(files().deleteFile(plan())).rejects.toThrow('Refused to delete');
    expect(fs.existsSync(path.join(outside, 'real', 'account.json'))).toBe(true);
  });

  it('refuses a plan-shaped path outside the workspace', async () => {
    fs.mkdirSync(path.join(outside, '.seed-plan'));
    const stray = path.join(outside, '.seed-plan', 'account.json');
    fs.writeFileSync(stray, '{}');
    await expect(files().deleteFile(stray)).rejects.toThrow('outside the workspace');
    expect(fs.existsSync(stray)).toBe(true);
  });

  it('retries once on a transient EBUSY and then deletes', async () => {
    fs.writeFileSync(plan(), '{}');
    const unlink = fs.promises.unlink.bind(fs.promises);
    const spy = jest
      .spyOn(fs.promises, 'unlink')
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
      .mockImplementation(unlink);
    try {
      await files().deleteFile(plan());
      expect(spy).toHaveBeenCalledTimes(2);
      expect(fs.existsSync(plan())).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('core seed plan files through the real VS Code host', () => {
  let root: string;
  const logger = (): ILogger => {
    const l: ILogger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: () => l
    };
    return l;
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pf-plan-')));
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: root } }];
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('writes a seed plan through the real VS Code host', async () => {
    const log = logger();
    const files = new VSCodeProjectFiles();
    const plan = {
      object: 'Account',
      orgId: '00D000000000001AAA',
      fingerprint: 'abc',
      records: [{ id: '001000000000001AAA', values: { Name: 'a' } }]
    };

    const ok = await writeSeedPlanFile(files, root, plan, log);
    expect(ok).toBe(true);

    expect(log.warn).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(root, SEED_PLAN_DIR, 'account.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, SEED_PLAN_DIR, '.gitignore'))).toBe(true);
    expect(await readSeedPlanFile(files, root, 'Account', log)).toMatchObject({
      object: 'Account',
      orgId: plan.orgId,
      records: plan.records
    });
  });

  it('reads a BOM plan and applies the schema checks through the real VS Code host', async () => {
    const log = logger();
    const files = new VSCodeProjectFiles();
    const dir = path.join(root, SEED_PLAN_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const body = (orgId?: string) =>
      JSON.stringify({
        'preview-generated-seed-plan': true,
        version: 1,
        object: 'Account',
        ...(orgId && { orgId }),
        fingerprint: 'abc',
        records: [
          { id: '001000000000001AAA', values: { Name: 'a', Gone__c: 'x' } },
          { id: '003000000000002AAA', values: { Name: 'b' } }
        ]
      });
    fs.writeFileSync(path.join(dir, 'account.json'), `\uFEFF${body('00D000000000001AAA')}`);

    const read = await readSeedPlanFile(files, root, 'Account', log, { keyPrefix: '001', fieldNames: ['Name'] });
    expect(read?.records).toEqual([{ id: '001000000000001AAA', values: { Name: 'a' } }]);

    // A plan with no org id is never trusted.
    fs.writeFileSync(path.join(dir, 'account.json'), body());
    expect(await readSeedPlanFile(files, root, 'Account', log)).toBeUndefined();
  });

  it('takes and releases the seed lock through the real VS Code host', async () => {
    const log = logger();
    const lockFile = path.join(root, SEED_PLAN_DIR, SEED_LOCK_FILE);

    const lock = await acquireSeedLock(new VSCodeProjectFiles(), root, log, 5 * 60 * 1000);

    expect(lock.status).toBe('held');
    expect(fs.existsSync(lockFile)).toBe(true);
    if (lock.status === 'held') await lock.release();
    expect(fs.existsSync(lockFile)).toBe(false);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
