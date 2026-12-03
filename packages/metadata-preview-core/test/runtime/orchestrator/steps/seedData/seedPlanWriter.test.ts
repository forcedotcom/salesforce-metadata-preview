import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  SEED_PLAN_TAG,
  isValidObjectApiName,
  writeSeedPlanFile
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanWriter';
import { IProjectFiles } from '../../../../../src/sdk/projectFiles';
import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

const records = [
  { id: '001A', values: { Name: 'Acme', Industry: 'Tech' } },
  { id: '001B', values: { Name: 'Globex' } }
];

describe('writeSeedPlanFile', () => {
  let root: string;
  let outside: string;
  const logger = createStubLogger();
  const planDir = () => path.join(fs.realpathSync(root), '.seed-plan');
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(planDir(), name), 'utf8'));
  const projectFiles: IProjectFiles = createNodeProjectFiles();
  const write = (object: string) => writeSeedPlanFile(projectFiles, root, '00Dxx', object, records, logger);

  beforeEach(() => {
    jest.clearAllMocks();
    root = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-root-'));
    outside = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-outside-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('skips (no write) when the host lacks statPath, realPath or isPathInside', async () => {
    for (const missing of ['statPath', 'realPath', 'isPathInside'] as const) {
      const pf = createNodeProjectFiles({ [missing]: undefined });
      expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(false);
    }
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
  });

  it('calls host methods with the host as receiver (a class host uses `this`)', async () => {
    const node = createNodeProjectFiles();
    const host: IProjectFiles = {
      seedPlanDir: node.seedPlanDir,
      async statPath(p) {
        if (this !== host) throw new TypeError('statPath called detached');
        return node.statPath!(p);
      },
      async realPath(p) {
        if (this !== host) throw new TypeError('realPath called detached');
        return node.realPath!(p);
      },
      async readFile(p) {
        if (this !== host) throw new TypeError('readFile called detached');
        return node.readFile!(p);
      },
      async writeFile(p, c, o) {
        if (this !== host) throw new TypeError('writeFile called detached');
        return node.writeFile!(p, c, o);
      },
      isPathInside(a, b) {
        if (this !== host) throw new TypeError('isPathInside called detached');
        return node.isPathInside!(a, b);
      }
    } as IProjectFiles;
    expect(await writeSeedPlanFile(host, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(await writeSeedPlanFile(host, root, '00Dxx', 'Account', records, logger)).toBe(true); // existing .gitignore and plan: readFile paths
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'Account.json']);
  });

  it('writes a tagged file with the org, object and inserted records', async () => {
    expect(await write('Account')).toBe(true);
    expect(read('Account.json')).toEqual({
      [SEED_PLAN_TAG]: true,
      orgId: '00Dxx',
      object: 'Account',
      records: [
        { id: '001A', Name: 'Acme', Industry: 'Tech' },
        { id: '001B', Name: 'Globex' }
      ]
    });
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'Account.json']); // no temp files left
  });

  it('writes under the folder name the host gives as seedPlanDir', async () => {
    const pf = createNodeProjectFiles({ seedPlanDir: '.my-plans' });
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(fs.readdirSync(path.join(fs.realpathSync(root), '.my-plans')).sort()).toEqual([
      '.gitignore',
      'Account.json'
    ]);
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
  });

  it('writes nothing and does not throw when the host gives no seedPlanDir', async () => {
    const pf = createNodeProjectFiles({ seedPlanDir: undefined });
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('seedPlanDir'));
  });

  it.each([
    ['empty', ''],
    ['a dot', '.'],
    ['two dots', '..'],
    ['a forward slash', 'a/b'],
    ['a backslash', 'a\\b'],
    ['a NUL', 'a\0b'],
    ['a colon', 'C:plans'],
    ['a stream marker', 'plans:stream'],
    ['leading whitespace', ' plans'],
    ['trailing whitespace', 'plans ']
  ])('writes nothing and does not throw when seedPlanDir is %s', async (_name, seedPlanDir) => {
    const pf = createNodeProjectFiles({ seedPlanDir });
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('seedPlanDir'));
  });

  it('runs writes for one project one at a time', async () => {
    let active = 0;
    let maxActive = 0;
    const pf = createNodeProjectFiles();
    const realWrite = pf.writeFile!;
    pf.writeFile = async (p, c) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 5));
      await realWrite(p, c);
      active--;
    };
    const results = await Promise.all(
      ['Account', 'Contact', 'Lead'].map(o => writeSeedPlanFile(pf, root, '00Dxx', o, records, logger))
    );
    expect(results).toEqual([true, true, true]);
    expect(maxActive).toBe(1);
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'Account.json', 'Contact.json', 'Lead.json']);
  });

  it('records deferred references as names only', async () => {
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger, [
      { field: 'Other__c', target: 'Other' }
    ]);
    expect(read('Account.json').deferredReferences).toEqual([{ field: 'Other__c', target: 'Other' }]);
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger);
    expect(read('Account.json')).not.toHaveProperty('deferredReferences');
  });

  it('accepts custom and namespaced object names', async () => {
    expect(await write('Car__c')).toBe(true);
    expect(await write('ns__Car__c')).toBe(true);
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'Car__c.json', 'ns__Car__c.json']);
  });

  it('overwrites a file it generated earlier', async () => {
    await write('Account');
    expect(
      await writeSeedPlanFile(projectFiles, root, '00Dyy', 'Account', [{ id: '001Z', values: { Name: 'New' } }], logger)
    ).toBe(true);
    expect(read('Account.json')).toMatchObject({ orgId: '00Dyy', records: [{ id: '001Z', Name: 'New' }] });
  });

  it.each([
    '../x',
    'a/b',
    'a\\b',
    '/etc/passwd',
    '..',
    '.',
    '',
    'Acc ount',
    'Account.json',
    'Acc\u0000',
    '1Account',
    'a__'
  ])('rejects the object name %p and writes nothing', async name => {
    expect(isValidObjectApiName(name)).toBe(false);
    expect(await write(name)).toBe(false);
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
    expect(fs.readdirSync(path.dirname(root)).includes('x')).toBe(false);
  });

  it('rejects an absolute path as an object name', async () => {
    expect(await write(path.join(outside, 'evil'))).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('refuses when .seed-plan is a symlink to another folder', async () => {
    fs.symlinkSync(outside, path.join(root, '.seed-plan'));
    expect(await write('Account')).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not a plain folder'));
  });

  it('refuses when .seed-plan is a regular file', async () => {
    fs.writeFileSync(path.join(root, '.seed-plan'), 'x');
    expect(await write('Account')).toBe(false);
    expect(fs.readFileSync(path.join(root, '.seed-plan'), 'utf8')).toBe('x');
  });

  it('refuses when the target file is a symlink, even to a tagged file', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan'));
    const victim = path.join(outside, 'victim.json');
    fs.writeFileSync(victim, JSON.stringify({ [SEED_PLAN_TAG]: true }));
    fs.symlinkSync(victim, path.join(root, '.seed-plan', 'Account.json'));
    expect(await write('Account')).toBe(false);
    expect(JSON.parse(fs.readFileSync(victim, 'utf8'))).toEqual({ [SEED_PLAN_TAG]: true });
  });

  it('never overwrites an untagged or unparseable existing file', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan'));
    const untagged = path.join(root, '.seed-plan', 'Account.json');
    fs.writeFileSync(untagged, JSON.stringify({ mine: true }));
    expect(await write('Account')).toBe(false);
    expect(JSON.parse(fs.readFileSync(untagged, 'utf8'))).toEqual({ mine: true });

    const falseTag = path.join(root, '.seed-plan', 'Lead.json');
    fs.writeFileSync(falseTag, JSON.stringify({ [SEED_PLAN_TAG]: false }));
    expect(await write('Lead')).toBe(false);

    const garbage = path.join(root, '.seed-plan', 'Case.json');
    fs.writeFileSync(garbage, 'not json');
    expect(await write('Case')).toBe(false);
    expect(fs.readFileSync(garbage, 'utf8')).toBe('not json');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not generated by the previewer'));
  });

  it('refuses when the target is a directory', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan', 'Account.json'), { recursive: true });
    expect(await write('Account')).toBe(false);
  });

  it('refuses when the project root does not exist, without creating it', async () => {
    const missing = path.join(root, 'nope');
    expect(await writeSeedPlanFile(projectFiles, missing, '00D', 'Account', records, logger)).toBe(false);
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('does not throw on a write failure and writes no plan file', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan'));
    const failing = createNodeProjectFiles({
      writeFile: async () => {
        throw new Error('EACCES: permission denied');
      }
    });
    await expect(writeSeedPlanFile(failing, root, '00Dxx', 'Account', records, logger)).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Could not write seed plan file'));
    expect(fs.readdirSync(path.join(root, '.seed-plan'))).toEqual([]);
  });

  it('writes nothing when the host has no writeFile', async () => {
    const { writeFile: _w, ...readOnly } = projectFiles;
    expect(await writeSeedPlanFile(readOnly, root, '00Dxx', 'Account', records, logger)).toBe(false);
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
  });

  it('does not overwrite an existing file when the host cannot read', async () => {
    await write('Account');
    const { readFile: _r, ...noRead } = projectFiles;
    expect(await writeSeedPlanFile(noRead, root, '00Dyy', 'Account', records, logger)).toBe(false);
  });
});

describe('writeSeedPlanFile .gitignore', () => {
  let root: string;
  const logger = createStubLogger();
  const projectFiles = createNodeProjectFiles();
  const gitignore = () => path.join(fs.realpathSync(root), '.seed-plan', '.gitignore');
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-gi-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('writes .gitignore with * on first create', async () => {
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(fs.readFileSync(gitignore(), 'utf8')).toBe('*\n');
  });

  it('writes .gitignore when the folder already exists without one', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan'));
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(fs.readFileSync(gitignore(), 'utf8')).toBe('*\n');
  });

  // Honors `exclusive` like a real host (flag wx).
  const exclusiveHost = () =>
    createNodeProjectFiles({
      writeFile: async (p, c, options) => {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, c, { flag: options?.exclusive ? 'wx' : 'w' });
      }
    });

  it('creates .gitignore exclusively', async () => {
    const writeFile = jest.fn(exclusiveHost().writeFile!);
    const pf = { ...exclusiveHost(), writeFile };
    await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger);
    expect(writeFile).toHaveBeenCalledWith(gitignore(), '*\n', { exclusive: true });
  });

  it('treats EEXIST from the exclusive create as fine (lost race, nothing clobbered)', async () => {
    const real = exclusiveHost();
    const pf = {
      ...real,
      writeFile: async (p: string, c: string, o?: { exclusive?: boolean }) => {
        if (p.endsWith('.gitignore')) {
          // Another writer wins between our stat and our create.
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, 'theirs\n');
        }
        return real.writeFile!(p, c, o);
      }
    };
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(fs.readFileSync(gitignore(), 'utf8')).toBe('theirs\n');
    expect(fs.existsSync(path.join(path.dirname(gitignore()), 'Account.json'))).toBe(true);
  });

  it('keeps a CRLF copy of the same line as is (no rewrite)', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan'));
    fs.writeFileSync(gitignore(), '*\r\n');
    const writeFile = jest.fn(projectFiles.writeFile!);
    expect(await writeSeedPlanFile({ ...projectFiles, writeFile }, root, '00Dxx', 'Account', records, logger)).toBe(
      true
    );
    expect(fs.readFileSync(gitignore(), 'utf8')).toBe('*\r\n');
    expect(writeFile).not.toHaveBeenCalledWith(gitignore(), expect.anything());
  });

  it('serializes writes whichever way the project root is spelled', async () => {
    let running = 0;
    let overlap = false;
    const pf = createNodeProjectFiles({
      writeFile: async (p, c) => {
        running++;
        overlap ||= running > 1;
        await new Promise(r => setTimeout(r, 5));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, c);
        running--;
      }
    });
    const roots = [root, `${root}/`, root.replace(/\\/g, '/')];
    await Promise.all(roots.map((r, i) => writeSeedPlanFile(pf, r, '00Dxx', `Obj${i}`, records, logger)));
    expect(overlap).toBe(false);
  });

  it('concurrent writers all succeed and leave one intact .gitignore', async () => {
    const pf = exclusiveHost();
    const results = await Promise.all(
      ['Account', 'Contact', 'Lead', 'Case'].map(o => writeSeedPlanFile(pf, root, '00Dxx', o, records, logger))
    );
    expect(results).toEqual([true, true, true, true]);
    expect(fs.readFileSync(gitignore(), 'utf8')).toBe('*\n');
  });

  describe('realPath case folding (the host decides)', () => {
    const upperPlanDir = (isPathInside: IProjectFiles['isPathInside']) =>
      createNodeProjectFiles({
        isPathInside,
        realPath: async p => {
          const real = fs.realpathSync(p);
          return real.endsWith('.seed-plan') ? real.replace(/\.seed-plan$/, '.SEED-PLAN') : real;
        }
      });
    const insideIgnoringCase = (root: string, file: string) => {
      const rel = path.relative(root.toLowerCase(), file.toLowerCase());
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };

    it('accepts a differently cased real path when the host says the paths are the same', async () => {
      fs.mkdirSync(path.join(root, '.seed-plan'));
      expect(await writeSeedPlanFile(upperPlanDir(insideIgnoringCase), root, '00Dxx', 'Account', records, logger)).toBe(
        true
      );
    });

    it('refuses a differently cased real path when the host compares case-sensitively', async () => {
      fs.mkdirSync(path.join(root, '.seed-plan'));
      expect(
        await writeSeedPlanFile(
          upperPlanDir(createNodeProjectFiles().isPathInside),
          root,
          '00Dxx',
          'Account',
          records,
          logger
        )
      ).toBe(false);
    });
  });

  describe('an existing .gitignore', () => {
    const planFile = () => path.join(path.dirname(gitignore()), 'Account.json');
    const seedDir = () => fs.mkdirSync(path.dirname(gitignore()), { recursive: true });
    const spied = (overrides: Parameters<typeof createNodeProjectFiles>[0] = {}) => {
      const pf = createNodeProjectFiles(overrides);
      const writeFile = jest.fn(pf.writeFile!);
      return { pf: { ...pf, writeFile }, writeFile };
    };

    it('is left alone when it already has the expected content', async () => {
      seedDir();
      fs.writeFileSync(gitignore(), '*\n');
      const { pf, writeFile } = spied();
      expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(true);
      expect(writeFile).not.toHaveBeenCalledWith(gitignore(), expect.anything(), expect.anything());
      expect(writeFile).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['empty (interrupted exclusive create)', ''],
      ['negated by the user', '!*\n'],
      ['edited by the user', 'custom\n']
    ])('is rewritten with the expected content when it is %s', async (_name, content) => {
      seedDir();
      fs.writeFileSync(gitignore(), content);
      expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
      expect(fs.readFileSync(gitignore(), 'utf8')).toBe('*\n');
      expect(fs.existsSync(planFile())).toBe(true);
    });

    it('is rewritten when the host cannot read it back', async () => {
      seedDir();
      fs.writeFileSync(gitignore(), '!*\n');
      const { readFile: _r, ...noRead } = projectFiles;
      await writeSeedPlanFile(noRead, root, '00Dxx', 'Account', records, logger);
      expect(fs.readFileSync(gitignore(), 'utf8')).toBe('*\n');
    });

    it('is not written through when it is a symlink: warns and writes no plan', async () => {
      seedDir();
      fs.writeFileSync(gitignore(), '*\n');
      const { pf, writeFile } = spied({
        statPath: async p => {
          const s = await projectFiles.statPath!(p);
          return p === gitignore() && s ? { ...s, isFile: false, isSymbolicLink: true } : s;
        }
      });
      expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(false);
      expect(writeFile).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('.gitignore'));
      expect(fs.existsSync(planFile())).toBe(false);
    });

    it('is not written through when it is a directory: warns and writes no plan', async () => {
      fs.mkdirSync(gitignore(), { recursive: true });
      const { pf, writeFile } = spied();
      expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(false);
      expect(writeFile).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('.gitignore'));
      expect(fs.existsSync(planFile())).toBe(false);
    });
  });

  it('does not write the plan when the .gitignore cannot be written', async () => {
    const pf = createNodeProjectFiles({
      writeFile: async () => {
        throw new Error('EACCES');
      }
    });
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(false);
  });
});

describe('writeSeedPlanFile with Windows-style paths', () => {
  const logger = createStubLogger();
  const records = [{ id: '001A', values: { Name: 'Acme' } }];

  const fake = (root: string) => {
    const dirs = new Set<string>([root]);
    const written: string[] = [];
    const projectFiles: IProjectFiles = {
      getSourcePaths: async () => ({ fsPaths: [] }),
      listPermissionSets: async () => [],
      seedPlanDir: '.seed-plan',
      statPath: async p =>
        dirs.has(p)
          ? { isFile: false, isDirectory: true, isSymbolicLink: false, size: 0 }
          : written.includes(p)
            ? { isFile: true, isDirectory: false, isSymbolicLink: false, size: 0 }
            : undefined,
      realPath: async p => p,
      isPathInside: (a, b) => b.startsWith(a),
      writeFile: async p => {
        written.push(p);
        // Writing the .gitignore creates the folder.
        dirs.add(p.slice(0, p.lastIndexOf('\\')));
      }
    };
    return { projectFiles, written };
  };

  it('joins with backslashes under a drive-letter root', async () => {
    const { projectFiles, written } = fake('C:\\Users\\me\\proj');
    expect(await writeSeedPlanFile(projectFiles, 'C:\\Users\\me\\proj', '00Dxx', 'Account', records, logger)).toBe(
      true
    );
    expect(written).toEqual([
      'C:\\Users\\me\\proj\\.seed-plan\\.gitignore',
      'C:\\Users\\me\\proj\\.seed-plan\\Account.json'
    ]);
  });

  it('does not double the separator for a root with a trailing backslash', async () => {
    const { projectFiles, written } = fake('C:\\');
    expect(await writeSeedPlanFile(projectFiles, 'C:\\', '00Dxx', 'Account', records, logger)).toBe(true);
    expect(written[1]).toBe('C:\\.seed-plan\\Account.json');
  });

  it('keeps forward slashes for a POSIX root', async () => {
    const { projectFiles, written } = fake('/home/me/proj');
    projectFiles.writeFile = async p => {
      written.push(p);
    };
    await writeSeedPlanFile(projectFiles, '/home/me/proj', '00Dxx', 'Account', records, logger);
    expect(written).toContain('/home/me/proj/.seed-plan/Account.json');
  });
});

describe('writeSeedPlanFile on a host with no `process` global', () => {
  it('still writes, and writes again (core reads no OS facts)', async () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-noproc-'));
    // The test host's own temp-file naming reads process.pid, so it writes plainly instead.
    const host = createNodeProjectFiles({
      writeFile: async (p, c) => {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, c);
      }
    });
    const real = globalThis.process;
    const logger = createStubLogger();
    try {
      (globalThis as { process?: unknown }).process = undefined;
      const first = await writeSeedPlanFile(host, root, '00Dxx', 'Account', records, logger);
      const second = await writeSeedPlanFile(host, root, '00Dxx', 'Account', records, logger);
      expect(logger.warn).not.toHaveBeenCalled();
      expect([first, second]).toEqual([true, true]);
    } finally {
      (globalThis as { process?: unknown }).process = real;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
