import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  SEED_PLAN_TAG,
  SeedPlanInput,
  isValidObjectApiName,
  MAX_STORED_RECORDS,
  readSeedPlanFile,
  removeStaleSeedPlans,
  writeSeedPlanFile as writePlan
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedPlanWriter';
import { IProjectFiles } from '../../../../../src/sdk/projectFiles';
import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';
import { trySymlink } from '../../../../helpers/symlink';

const records = [
  { id: '001xx0000000001AAA', values: { Name: 'Acme', Industry: 'Tech' } },
  { id: '001xx0000000002AAA', values: { Name: 'Globex' } }
];

const writeSeedPlanFile = (
  pf: IProjectFiles,
  root: string,
  orgId: string,
  object: string,
  recs: Array<{ id: string; values: Record<string, unknown> }>,
  log: ReturnType<typeof createStubLogger>,
  extra: Partial<Pick<SeedPlanInput, 'fingerprint' | 'deferredReferences' | 'inProgress'>> = {}
) => writePlan(pf, root, { orgId, object, fingerprint: 'fp1', records: recs, ...extra }, log);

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
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'account.json']);
  });

  it('writes a tagged file with the org, object and inserted records', async () => {
    expect(await write('Account')).toBe(true);
    expect(read('account.json')).toEqual({
      [SEED_PLAN_TAG]: true,
      version: 1,
      object: 'Account',
      orgId: '00Dxx',
      fingerprint: 'fp1',
      records: [
        { id: '001xx0000000001AAA', values: { Industry: 'Tech', Name: 'Acme' } },
        { id: '001xx0000000002AAA', values: { Name: 'Globex' } }
      ]
    });
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'account.json']); // no temp files left
  });

  it('writes under the folder name the host gives as seedPlanDir', async () => {
    const pf = createNodeProjectFiles({ seedPlanDir: '.my-plans' });
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(fs.readdirSync(path.join(fs.realpathSync(root), '.my-plans')).sort()).toEqual([
      '.gitignore',
      'account.json'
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
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'account.json', 'contact.json', 'lead.json']);
  });

  it('records deferred references as names only', async () => {
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger, {
      deferredReferences: [{ field: 'Other__c', target: 'Other' }]
    });
    expect(read('account.json').deferredReferences).toEqual([{ field: 'Other__c', target: 'Other' }]);
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger);
    expect(read('account.json')).not.toHaveProperty('deferredReferences');
  });

  it('accepts custom and namespaced object names', async () => {
    expect(await write('Car__c')).toBe(true);
    expect(await write('ns__Car__c')).toBe(true);
    expect(fs.readdirSync(planDir()).sort()).toEqual(['.gitignore', 'car__c.json', 'ns__car__c.json']);
  });

  it('updates a file it generated earlier', async () => {
    await write('Account');
    expect(
      await writeSeedPlanFile(projectFiles, root, '00Dyy', 'Account', [{ id: '001Z', values: { Name: 'New' } }], logger)
    ).toBe(true);
    expect(read('account.json')).toMatchObject({ orgId: '00Dyy', records: [{ id: '001Z', values: { Name: 'New' } }] });
  });

  describe('update in place', () => {
    const file = () => path.join(planDir(), 'account.json');
    const seedExisting = (extra: Record<string, unknown>) => {
      fs.mkdirSync(planDir());
      fs.writeFileSync(
        file(),
        JSON.stringify({
          zNote: 'mine',
          [SEED_PLAN_TAG]: true,
          version: 1,
          object: 'Account',
          orgId: '00Dxx0000000009AAA',
          aNote: 1,
          ...extra
        })
      );
    };

    it('keeps unknown top-level keys in their order and appends new ones', async () => {
      seedExisting({ records: [] });
      expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
      expect(Object.keys(read('account.json'))).toEqual([
        'zNote',
        SEED_PLAN_TAG,
        'version',
        'object',
        'orgId',
        'aNote',
        'records',
        'fingerprint'
      ]);
      expect(read('account.json')).toMatchObject({ zNote: 'mine', aNote: 1 });
    });

    it('keeps a schemaSource tag left by an older plan file as an unknown key', async () => {
      seedExisting({ schemaSource: 'local', records: [] });
      expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
      expect(read('account.json').schemaSource).toBe('local');
    });

    it('updates the known fields from the current run', async () => {
      seedExisting({ fingerprint: 'old', version: 7, records: [{ id: '001xx0000000009AAA', values: {} }] });
      await writeSeedPlanFile(projectFiles, root, '00Dyy', 'Account', records, logger, { fingerprint: 'fp2' });
      expect(read('account.json')).toMatchObject({
        [SEED_PLAN_TAG]: true,
        version: 1,
        object: 'Account',
        orgId: '00Dyy',
        fingerprint: 'fp2'
      });
    });

    it('removes deferredReferences when the current list is empty and sets it when not', async () => {
      seedExisting({ deferredReferences: [{ field: 'A__c', target: 'A' }] });
      await writeSeedPlanFile(projectFiles, root, '00Dxx0000000001AAA', 'Account', records, logger);
      expect(read('account.json')).not.toHaveProperty('deferredReferences');
      await writeSeedPlanFile(projectFiles, root, '00Dxx0000000001AAA', 'Account', records, logger, {
        deferredReferences: [{ field: 'B__c', target: 'B' }]
      });
      expect(read('account.json').deferredReferences).toEqual([{ field: 'B__c', target: 'B' }]);
      expect(read('account.json').zNote).toBe('mine');
    });

    it('replaces records with exactly what the caller gives', async () => {
      seedExisting({ records: [{ id: '001xx0000000009AAA', values: { Name: 'Old' } }] });
      const given = [{ id: 'n1', values: { b: 1, a: 2 } }];
      await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', given, logger);
      expect(read('account.json').records).toEqual([{ id: 'n1', values: { a: 2, b: 1 } }]);
    });

    it('still refuses an untagged file, an oversize file and a symlink', async () => {
      fs.mkdirSync(planDir());
      fs.writeFileSync(file(), JSON.stringify({ keep: true }));
      expect(await write('Account')).toBe(false);
      expect(read('account.json')).toEqual({ keep: true });

      fs.writeFileSync(file(), JSON.stringify({ [SEED_PLAN_TAG]: true, pad: 'x'.repeat(10 * 1024 * 1024 + 10) }));
      expect(await write('Account')).toBe(false);

      fs.rmSync(file());
      const victim = path.join(outside, 'v.json');
      fs.writeFileSync(victim, JSON.stringify({ [SEED_PLAN_TAG]: true }));
      fs.symlinkSync(victim, file());
      expect(await write('Account')).toBe(false);
      expect(JSON.parse(fs.readFileSync(victim, 'utf8'))).toEqual({ [SEED_PLAN_TAG]: true });
    });

    it('creates the file on first write', async () => {
      expect(fs.existsSync(file())).toBe(false);
      expect(await write('Account')).toBe(true);
      expect(read('account.json')).toMatchObject({ [SEED_PLAN_TAG]: true, object: 'Account' });
    });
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
    'account.json',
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
    fs.symlinkSync(victim, path.join(root, '.seed-plan', 'account.json'));
    expect(await write('Account')).toBe(false);
    expect(JSON.parse(fs.readFileSync(victim, 'utf8'))).toEqual({ [SEED_PLAN_TAG]: true });
  });

  it('never overwrites an untagged or unparseable existing file', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan'));
    const untagged = path.join(root, '.seed-plan', 'account.json');
    fs.writeFileSync(untagged, JSON.stringify({ mine: true }));
    expect(await write('Account')).toBe(false);
    expect(JSON.parse(fs.readFileSync(untagged, 'utf8'))).toEqual({ mine: true });

    const falseTag = path.join(root, '.seed-plan', 'lead.json');
    fs.writeFileSync(falseTag, JSON.stringify({ [SEED_PLAN_TAG]: false }));
    expect(await write('Lead')).toBe(false);

    const garbage = path.join(root, '.seed-plan', 'case.json');
    fs.writeFileSync(garbage, 'not json');
    expect(await write('Case')).toBe(false);
    expect(fs.readFileSync(garbage, 'utf8')).toBe('not json');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not generated by the previewer'));
  });

  it('refuses when the target is a directory', async () => {
    fs.mkdirSync(path.join(root, '.seed-plan', 'account.json'), { recursive: true });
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

  it('sorts value keys alphabetically at every level', async () => {
    const recs: Array<{ id: string; values: Record<string, unknown> }> = [
      { id: '1', values: { Zed: 1, Alpha: { b: 1, a: 2 }, Mid: [{ y: 1, x: 2 }] } }
    ];
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', recs, logger)).toBe(true);
    const text = fs.readFileSync(path.join(planDir(), 'account.json'), 'utf8');
    expect(Object.keys(read('account.json').records[0].values)).toEqual(['Alpha', 'Mid', 'Zed']);
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(text.indexOf('"x"')).toBeLessThan(text.indexOf('"y"'));
  });

  it('writes no plan for zero records', async () => {
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', [], logger)).toBe(false);
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
  });

  const inProgress = { fingerprint: undefined, inProgress: true };

  it('writes the pending marker: inProgress, no records and no fingerprint', async () => {
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', [], logger, inProgress)).toBe(true);
    const body = read('account.json');
    expect(body).toMatchObject({ orgId: '00Dxx', records: [], inProgress: true });
    expect(body).not.toHaveProperty('fingerprint');
  });

  it('writes no marker for zero records unless the plan is inProgress', async () => {
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', [], logger, { fingerprint: 'fp1' })).toBe(
      false
    );
  });

  it('drops the old fingerprint when the pending marker replaces a finished plan', async () => {
    await write('Account');
    expect(read('account.json').fingerprint).toBe('fp1');
    expect(read('account.json')).not.toHaveProperty('inProgress');
    await writeSeedPlanFile(projectFiles, root, '00Dyy', 'Account', [], logger, inProgress);
    const body = read('account.json');
    expect(body).toMatchObject({ orgId: '00Dyy', records: [], inProgress: true });
    expect(body).not.toHaveProperty('fingerprint');
  });

  it('keeps inProgress with the records that went in, then the final write adds the fingerprint and drops it', async () => {
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records.slice(0, 1), logger, inProgress);
    expect(read('account.json')).toMatchObject({ inProgress: true, records: [{ id: records[0].id }] });
    expect(read('account.json')).not.toHaveProperty('fingerprint');
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger);
    const body = read('account.json');
    expect(body.fingerprint).toBe('fp1');
    expect(body).not.toHaveProperty('inProgress');
    expect(body.records).toHaveLength(2);
  });
});

describe('writeSeedPlanFile project root and file names', () => {
  const logger = createStubLogger();
  const records = [{ id: '001xx0000000001AAA', values: { Name: 'Acme' } }];
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-rootcase-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('refuses a project root that is a symlink to a file', async () => {
    const file = path.join(root, 'not-a-folder.txt');
    fs.writeFileSync(file, 'x');
    const link = path.join(root, 'link');
    if (!trySymlink(file, link, 'file')) return;
    const pf = createNodeProjectFiles();
    expect(await writeSeedPlanFile(pf, link, '00Dxx', 'Account', records, logger)).toBe(false);
    expect(await readSeedPlanFile(pf, link, 'Account', logger)).toBeUndefined();
    expect(fs.existsSync(path.join(root, '.seed-plan'))).toBe(false);
  });

  it('accepts a project root that is a symlink to a folder', async () => {
    const real = path.join(root, 'real');
    fs.mkdirSync(real);
    const link = path.join(root, 'link');
    if (!trySymlink(real, link, 'dir')) return;
    expect(await writeSeedPlanFile(createNodeProjectFiles(), link, '00Dxx', 'Account', records, logger)).toBe(true);
  });

  it('writes one lower-cased file per object whatever the casing of its name', async () => {
    const pf = createNodeProjectFiles();
    expect(await writeSeedPlanFile(pf, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(await writeSeedPlanFile(pf, root, '00Dyy', 'ACCOUNT', records, logger)).toBe(true);
    expect(await writeSeedPlanFile(pf, root, '00Dzz', 'Car__c', records, logger)).toBe(true);
    expect(fs.readdirSync(path.join(root, '.seed-plan')).sort()).toEqual(['.gitignore', 'account.json', 'car__c.json']);
    expect(JSON.parse(fs.readFileSync(path.join(root, '.seed-plan', 'account.json'), 'utf8')).orgId).toBe('00Dyy');
  });
});

describe('writeSeedPlanFile over a corrupted plan', () => {
  const logger = createStubLogger();
  const ORG = '00Dxx0000000001AAA';
  const GOOD = '001xx0000000009AAA';
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-corrupt-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const dir = () => path.join(root, '.seed-plan');
  const file = () => path.join(dir(), 'account.json');
  const fresh = [{ id: '001xx0000000001AAA', values: { Name: 'New' } }];
  const seedCorrupted = (body: Record<string, unknown> = { orgId: 'bad' }) => {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(
      file(),
      JSON.stringify({
        [SEED_PLAN_TAG]: true,
        extra: 'keep?',
        deferredReferences: [{ field: 'F', target: 'T' }],
        records: [{ id: GOOD, values: { Name: 'Old' } }],
        ...body
      })
    );
  };
  const withDelete = (overrides: Partial<IProjectFiles> = {}) => {
    const calls: string[] = [];
    const base = createNodeProjectFiles();
    const deleteFile = jest.fn(async (p: string) => {
      calls.push('delete');
      fs.rmSync(p, { force: true });
    });
    const writeFile: IProjectFiles['writeFile'] = async (p, c, o) => {
      if (!p.endsWith('.gitignore')) calls.push('write');
      return base.writeFile!(p, c, o);
    };
    return { calls, deleteFile, host: createNodeProjectFiles({ deleteFile, writeFile, ...overrides }) };
  };

  it('replaces a plan with an invalid org id from scratch when the host cannot delete', async () => {
    seedCorrupted();
    expect(await writeSeedPlanFile(createNodeProjectFiles(), root, ORG, 'Account', fresh, logger)).toBe(true);
    const written = JSON.parse(fs.readFileSync(file(), 'utf8'));
    expect(written.records).toEqual(fresh);
    expect(written.orgId).toBe(ORG);
    expect(written.extra).toBeUndefined();
    expect(written.deferredReferences).toBeUndefined();
    expect(JSON.stringify(written)).not.toContain('Old');
  });

  it('replaces a tagged file that is not valid JSON, and a plan with no org id', async () => {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(file(), `{ "${SEED_PLAN_TAG}": true, "records": [ {"id": `);
    const host = createNodeProjectFiles();
    const warnLogger = createStubLogger();
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, warnLogger)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).records).toEqual(fresh);
    expect((warnLogger.warn as jest.Mock).mock.calls[0][0]).toContain('Replacing corrupted plan');
    fs.writeFileSync(file(), JSON.stringify({ [SEED_PLAN_TAG]: true, extra: 'x', records: [] }));
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, logger)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).extra).toBeUndefined();
  });

  it('keeps the unknown keys of a valid plan that starts with a BOM', async () => {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(
      file(),
      `\uFEFF${JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, extra: 'keep', records: [] })}`
    );
    expect(await writeSeedPlanFile(createNodeProjectFiles(), root, ORG, 'Account', fresh, logger)).toBe(true);
    const written = JSON.parse(fs.readFileSync(file(), 'utf8'));
    expect(written.extra).toBe('keep');
    expect(written.records).toEqual(fresh);
  });

  it('still refuses a file that is not a plan at all', async () => {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(file(), '{nope');
    expect(await writeSeedPlanFile(createNodeProjectFiles(), root, ORG, 'Account', fresh, logger)).toBe(false);
    expect(fs.readFileSync(file(), 'utf8')).toBe('{nope');
  });

  it('deletes the corrupted plan before writing the new one', async () => {
    seedCorrupted();
    const { calls, deleteFile, host } = withDelete();
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, logger)).toBe(true);
    expect(calls).toEqual(['delete', 'write']);
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(path.basename(deleteFile.mock.calls[0][0])).toBe('account.json');
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).records).toEqual(fresh);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).extra).toBeUndefined();
  });

  it('leaves no plan file when the write after the delete fails', async () => {
    seedCorrupted();
    const base = createNodeProjectFiles();
    const writeFile: IProjectFiles['writeFile'] = async (p, c, o) => {
      if (p.endsWith('.gitignore')) return base.writeFile!(p, c, o);
      throw new Error('disk full');
    };
    const { deleteFile, host } = withDelete({ writeFile });
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, logger)).toBe(false);
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('writes nothing when the delete fails', async () => {
    seedCorrupted();
    const written: string[] = [];
    const base = createNodeProjectFiles();
    const writeFile: IProjectFiles['writeFile'] = async (p, c, o) => {
      written.push(p);
      return base.writeFile!(p, c, o);
    };
    const host = createNodeProjectFiles({ deleteFile: jest.fn().mockRejectedValue(new Error('locked')), writeFile });
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, logger)).toBe(false);
    expect(written.filter(p => !p.endsWith('.gitignore'))).toEqual([]);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).orgId).toBe('bad');
  });

  it('does not delete a plan whose only problem is a bad record id; it is updated in place', async () => {
    seedCorrupted({ orgId: ORG, records: [{ id: 'x', values: {} }] });
    const { deleteFile, host } = withDelete();
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, logger)).toBe(true);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).extra).toBe('keep?');
  });

  it('never calls deleteFile for a path that is not a guarded plan file', async () => {
    const { deleteFile, host } = withDelete();
    // a healthy plan, a bad object name, and an untagged file that is not ours
    expect(await writeSeedPlanFile(host, root, ORG, 'Account', fresh, logger)).toBe(true);
    expect(await writeSeedPlanFile(host, root, ORG, '../evil', fresh, logger)).toBe(false);
    fs.writeFileSync(path.join(dir(), 'lead.json'), JSON.stringify({ orgId: 'bad' }));
    expect(await writeSeedPlanFile(host, root, ORG, 'Lead', fresh, logger)).toBe(false);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(dir(), 'lead.json'), 'utf8')).toBe('{"orgId":"bad"}');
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
    expect(fs.existsSync(path.join(path.dirname(gitignore()), 'account.json'))).toBe(true);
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
  const records = [{ id: '001xx0000000001AAA', values: { Name: 'Acme' } }];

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
      'C:\\Users\\me\\proj\\.seed-plan\\account.json'
    ]);
  });

  it('does not double the separator for a root with a trailing backslash', async () => {
    const { projectFiles, written } = fake('C:\\');
    expect(await writeSeedPlanFile(projectFiles, 'C:\\', '00Dxx', 'Account', records, logger)).toBe(true);
    expect(written[1]).toBe('C:\\.seed-plan\\account.json');
  });

  it('keeps backslashes for a drive-letter root with mixed separators', async () => {
    const root = 'C:\\ws/proj';
    const { projectFiles, written } = fake(root);
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(written).toEqual(['C:\\ws/proj\\.seed-plan\\.gitignore', 'C:\\ws/proj\\.seed-plan\\account.json']);
  });

  it('does not double the separator for a root ending in a forward slash', async () => {
    const root = 'C:\\ws/';
    const { projectFiles, written } = fake(root);
    expect(await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger)).toBe(true);
    expect(written[1]).toBe('C:\\ws/.seed-plan\\account.json');
  });

  it('keeps forward slashes for a POSIX root', async () => {
    const { projectFiles, written } = fake('/home/me/proj');
    projectFiles.writeFile = async p => {
      written.push(p);
    };
    await writeSeedPlanFile(projectFiles, '/home/me/proj', '00Dxx', 'Account', records, logger);
    expect(written).toContain('/home/me/proj/.seed-plan/account.json');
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
      const first = await writeSeedPlanFile(host, root, '00Dxx0000000001', 'Account', records, logger);
      const second = await writeSeedPlanFile(host, root, '00Dxx0000000001', 'Account', records, logger);
      expect(logger.warn).not.toHaveBeenCalled();
      expect([first, second]).toEqual([true, true]);
    } finally {
      (globalThis as { process?: unknown }).process = real;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('readSeedPlanFile', () => {
  let root: string;
  let outside: string;
  const logger = createStubLogger();
  const projectFiles: IProjectFiles = createNodeProjectFiles();
  const dir = () => path.join(root, '.seed-plan');
  const ORG = '00Dxx0000000001AAA';
  const ID_A = '001xx0000000001AAA';
  const ID_B = '001xx0000000002AAA';
  const stored = [
    { id: ID_A, values: { Name: 'Acme', Industry: 'Tech' } },
    { id: ID_B, values: { Name: 'Globex' } }
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    root = fs.mkdtempSync(path.join(tmpdir(), 'seedplan-read-'));
    outside = fs.mkdtempSync(path.join(tmpdir(), 'seedplan-readout-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('round-trips a written plan', async () => {
    await writeSeedPlanFile(projectFiles, root, ORG, 'Account', stored, logger);
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toEqual({
      version: 1,
      object: 'Account',
      orgId: ORG,
      fingerprint: 'fp1',
      records: [
        { id: ID_A, values: { Industry: 'Tech', Name: 'Acme' } },
        { id: ID_B, values: { Name: 'Globex' } }
      ],
      deferredReferences: []
    });
  });

  it('reads inProgress as true only for a boolean true', async () => {
    fs.mkdirSync(dir());
    for (const [file, value] of [
      ['account', true],
      ['lead', false],
      ['case', 'true'],
      ['task', 1]
    ] as const)
      fs.writeFileSync(
        path.join(dir(), `${file}.json`),
        JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, records: [], inProgress: value })
      );
    fs.writeFileSync(
      path.join(dir(), 'event.json'),
      JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, records: [] })
    );
    const flag = async (name: string) => (await readSeedPlanFile(projectFiles, root, name, logger))?.inProgress;
    expect(await flag('Account')).toBe(true);
    for (const name of ['Lead', 'Case', 'Task', 'Event']) expect(await flag(name)).toBeFalsy();
  });

  it('reads the deferred references, drops malformed ones, and gives none for a file without the field', async () => {
    fs.mkdirSync(dir());
    fs.writeFileSync(
      path.join(dir(), 'account.json'),
      JSON.stringify({
        [SEED_PLAN_TAG]: true,
        orgId: ORG,
        records: [],
        deferredReferences: [{ field: 'Parent__c', target: 'Account' }, { field: 'Bad' }, 'x', { target: 'T' }]
      })
    );
    expect((await readSeedPlanFile(projectFiles, root, 'Account', logger))?.deferredReferences).toEqual([
      { field: 'Parent__c', target: 'Account' }
    ]);
    fs.writeFileSync(path.join(dir(), 'lead.json'), JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, records: [] }));
    expect((await readSeedPlanFile(projectFiles, root, 'Lead', logger))?.deferredReferences).toEqual([]);
    fs.writeFileSync(
      path.join(dir(), 'case.json'),
      JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, records: [], deferredReferences: 'nope' })
    );
    expect((await readSeedPlanFile(projectFiles, root, 'Case', logger))?.deferredReferences).toEqual([]);
  });

  it('returns undefined when there is no folder or file, and creates nothing', async () => {
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
    fs.mkdirSync(dir());
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
    expect(fs.readdirSync(dir())).toEqual([]);
  });

  it('returns undefined for a bad name, a symlinked folder or file, an untagged or broken file', async () => {
    expect(await readSeedPlanFile(projectFiles, root, '../x', logger)).toBeUndefined();
    fs.mkdirSync(dir());
    const victim = path.join(outside, 'v.json');
    fs.writeFileSync(victim, JSON.stringify({ [SEED_PLAN_TAG]: true, records: [] }));
    fs.symlinkSync(victim, path.join(dir(), 'account.json'));
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
    fs.writeFileSync(path.join(dir(), 'lead.json'), JSON.stringify({ mine: 1 }));
    expect(await readSeedPlanFile(projectFiles, root, 'Lead', logger)).toBeUndefined();
    fs.writeFileSync(path.join(dir(), 'case.json'), '{nope');
    expect(await readSeedPlanFile(projectFiles, root, 'Case', logger)).toBeUndefined();
    fs.rmSync(dir(), { recursive: true });
    fs.symlinkSync(outside, dir());
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
  });

  it('returns undefined when the host cannot read or stat', async () => {
    await writeSeedPlanFile(projectFiles, root, '00Dxx', 'Account', records, logger);
    expect(
      await readSeedPlanFile(createNodeProjectFiles({ readFile: undefined }), root, 'Account', logger)
    ).toBeUndefined();
    expect(
      await readSeedPlanFile(createNodeProjectFiles({ realPath: undefined }), root, 'Account', logger)
    ).toBeUndefined();
  });

  it('tolerates missing metadata and drops malformed records', async () => {
    fs.mkdirSync(dir());
    fs.writeFileSync(
      path.join(dir(), 'account.json'),
      JSON.stringify({
        [SEED_PLAN_TAG]: true,
        orgId: ORG,
        schemaSource: 'weird',
        records: [{ id: ID_A, values: { A: 1 } }, { id: ID_B }, 'x', { id: ID_B, values: [] }]
      })
    );
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toEqual({
      version: undefined,
      object: 'Account',
      orgId: ORG,
      fingerprint: undefined,
      records: [{ id: ID_A, values: { A: 1 } }],
      deferredReferences: []
    });
    fs.writeFileSync(path.join(dir(), 'lead.json'), JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG }));
    expect((await readSeedPlanFile(projectFiles, root, 'Lead', logger))?.records).toEqual([]);
  });

  it('does not read files larger than the cap', async () => {
    fs.mkdirSync(dir());
    const big = JSON.stringify({ [SEED_PLAN_TAG]: true, pad: 'x'.repeat(10 * 1024 * 1024 + 10) });
    fs.writeFileSync(path.join(dir(), 'account.json'), big);
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
  });

  it('passes the size cap to the host read, and treats a host that rejects it as not usable', async () => {
    await writeSeedPlanFile(projectFiles, root, ORG, 'Account', stored, logger);
    const readFile = jest.fn(projectFiles.readFile!);
    const spy = createNodeProjectFiles({ readFile });
    expect((await readSeedPlanFile(spy, root, 'Account', logger))?.records).toHaveLength(2);
    expect(readFile).toHaveBeenCalledWith(expect.stringContaining('account.json'), { maxBytes: 10 * 1024 * 1024 });

    const refusing = createNodeProjectFiles({ readFile: jest.fn().mockRejectedValue(new Error('too big')) });
    expect(await readSeedPlanFile(refusing, root, 'Account', logger)).toBeUndefined();
  });

  it('drops only the records with an invalid id, keeps the rest and warns once with the count', async () => {
    fs.mkdirSync(dir());
    const write = (ids: string[]) =>
      fs.writeFileSync(
        path.join(dir(), 'account.json'),
        JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, records: ids.map(id => ({ id, values: { A: 1 } })) })
      );
    for (const bad of ['', '001', `${ID_A}X`, '001xx00000000-1AAA']) {
      (logger.warn as jest.Mock).mockClear();
      write([ID_A, bad, ID_B]);
      const plan = await readSeedPlanFile(projectFiles, root, 'Account', logger);
      expect(plan?.records.map(r => r.id)).toEqual([ID_A, ID_B]);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('Dropped 1 record(s)');
    }
    (logger.warn as jest.Mock).mockClear();
    write(['x', 'y', ID_A]);
    expect((await readSeedPlanFile(projectFiles, root, 'Account', logger))?.records).toHaveLength(1);
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('Dropped 2 record(s)');
    (logger.warn as jest.Mock).mockClear();
    write(['001xx000000001A', ID_A]);
    expect((await readSeedPlanFile(projectFiles, root, 'Account', logger))?.records.map(r => r.id)).toEqual([
      '001xx000000001A',
      ID_A
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('treats a plan with an invalid org id as corrupted, and accepts 15 and 18 character org ids', async () => {
    fs.mkdirSync(dir());
    const plan = (orgId: unknown) =>
      fs.writeFileSync(
        path.join(dir(), 'account.json'),
        JSON.stringify({ [SEED_PLAN_TAG]: true, orgId, records: [{ id: ID_A, values: {} }] })
      );
    for (const bad of ['00Dxx', '001xx0000000001AAA', '00Dxx000000000/AAA']) {
      (logger.warn as jest.Mock).mockClear();
      plan(bad);
      expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
      expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('corrupted plan');
    }
    for (const good of ['00Dxx0000000001', ORG]) {
      plan(good);
      expect((await readSeedPlanFile(projectFiles, root, 'Account', logger))?.orgId).toBe(good);
    }
  });

  it('treats a plan with no org id as corrupted: it cannot be matched to an org', async () => {
    fs.mkdirSync(dir());
    fs.writeFileSync(
      path.join(dir(), 'account.json'),
      JSON.stringify({ [SEED_PLAN_TAG]: true, records: [{ id: ID_A, values: {} }] })
    );
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('no org id');
  });

  it('reads a plan that starts with a UTF-8 BOM', async () => {
    fs.mkdirSync(dir());
    fs.writeFileSync(
      path.join(dir(), 'account.json'),
      `\uFEFF${JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, records: [{ id: ID_A, values: { Name: 'a' } }] })}`
    );
    expect((await readSeedPlanFile(projectFiles, root, 'Account', logger))?.records).toEqual([
      { id: ID_A, values: { Name: 'a' } }
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('treats a tagged file that is not valid JSON as corrupted, not as foreign', async () => {
    fs.mkdirSync(dir());
    fs.writeFileSync(path.join(dir(), 'account.json'), `{ "${SEED_PLAN_TAG}": true, "records": [ {"id": `);
    expect(await readSeedPlanFile(projectFiles, root, 'Account', logger)).toBeUndefined();
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('corrupted plan');
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('not valid JSON');
  });

  it('gives an accurate reason when it refuses a file', async () => {
    fs.mkdirSync(dir());
    fs.writeFileSync(path.join(dir(), 'account.json'), '{nope');
    await readSeedPlanFile(projectFiles, root, 'Account', logger);
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('not generated by the previewer');
    (logger.warn as jest.Mock).mockClear();
    fs.writeFileSync(
      path.join(dir(), 'lead.json'),
      JSON.stringify({ [SEED_PLAN_TAG]: true, pad: 'x'.repeat(10 * 1024 * 1024 + 10) })
    );
    await readSeedPlanFile(projectFiles, root, 'Lead', logger);
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('larger than the plan size limit');
    expect((logger.warn as jest.Mock).mock.calls[0][0]).not.toContain('not generated');
    (logger.warn as jest.Mock).mockClear();
    const failing = createNodeProjectFiles({
      readFile: async () => {
        throw new Error('EACCES: denied');
      }
    });
    await readSeedPlanFile(failing, root, 'Account', logger);
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('could not be read');
  });

  describe('checks against the schema', () => {
    const write = (records: unknown[]) => {
      fs.mkdirSync(dir(), { recursive: true });
      fs.writeFileSync(
        path.join(dir(), 'account.json'),
        JSON.stringify({ [SEED_PLAN_TAG]: true, orgId: ORG, fingerprint: 'fp', records })
      );
    };

    it('drops records whose id has another key prefix', async () => {
      write([
        { id: ID_A, values: {} },
        { id: '003xx0000000001AAA', values: {} }
      ]);
      const plan = await readSeedPlanFile(projectFiles, root, 'Account', logger, { keyPrefix: '001' });
      expect(plan?.records.map(r => r.id)).toEqual([ID_A]);
      expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('Dropped 1 record(s)');
      // Without a prefix to check against, both are kept.
      expect((await readSeedPlanFile(projectFiles, root, 'Account', logger))?.records).toHaveLength(2);
    });

    it('drops value keys that are not fields of the object, ignoring case', async () => {
      write([{ id: ID_A, values: { name: 'a', Evil__c: 'x', Industry: 'Tech' } }]);
      const plan = await readSeedPlanFile(projectFiles, root, 'Account', logger, { fieldNames: ['Name', 'Industry'] });
      expect(plan?.records[0].values).toEqual({ name: 'a', Industry: 'Tech' });
      expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('Dropped 1 value(s)');
    });

    it('keeps at most MAX_STORED_RECORDS records and says so once', async () => {
      const many = Array.from({ length: MAX_STORED_RECORDS + 5 }, (_, i) => ({
        id: `001xx${String(i).padStart(10, '0')}AAA`,
        values: {}
      }));
      write(many);
      const plan = await readSeedPlanFile(projectFiles, root, 'Account', logger);
      expect(plan?.records).toHaveLength(MAX_STORED_RECORDS);
      expect(plan?.records[0].id).toBe(many[0].id);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain('Dropped 5 record(s)');
    });
  });

  it('reads a plan written under a differently cased object name', async () => {
    await writeSeedPlanFile(projectFiles, root, ORG, 'Account', stored, logger);
    expect((await readSeedPlanFile(projectFiles, root, 'ACCOUNT', logger))?.records).toHaveLength(2);
  });
});

describe('removeStaleSeedPlans', () => {
  let root: string;
  const logger = createStubLogger();
  const dir = () => path.join(root, '.seed-plan');
  const plan = (object: string) =>
    JSON.stringify({ [SEED_PLAN_TAG]: true, version: 1, object, orgId: '00Dxx0000000001AAA', records: [] });
  const put = (name: string, content: string) => {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(path.join(dir(), name), content);
  };
  const exists = (name: string) => fs.existsSync(path.join(dir(), name));
  const del = { deleteFile: async (p: string) => fs.rmSync(p, { force: true }) };
  const pf = createNodeProjectFiles(del);

  beforeEach(() => {
    jest.clearAllMocks();
    root = fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-stale-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('deletes the plan of an object the project no longer uses and keeps the used ones (any case)', async () => {
    put('car__c.json', plan('Car__c'));
    put('gone__c.json', plan('Gone__c'));
    put('account.json', plan('Account'));
    expect(await removeStaleSeedPlans(pf, root, ['car__c', 'Account'], logger)).toBe(1);
    expect(exists('gone__c.json')).toBe(false);
    expect(exists('car__c.json')).toBe(true);
    expect(exists('account.json')).toBe(true);
  });

  it('leaves files that are not our plans (foreign json, damaged json, the gitignore and lock)', async () => {
    put('mine__c.json', '{"mine":true}');
    put('broken__c.json', `{"${SEED_PLAN_TAG}": true, "records": [`);
    put('.gitignore', '*\n');
    put('.seed-lock.json', '{"startedAt":1}');
    expect(await removeStaleSeedPlans(pf, root, [], logger)).toBe(0);
    expect(fs.readdirSync(dir()).sort()).toEqual(['.gitignore', '.seed-lock.json', 'broken__c.json', 'mine__c.json']);
  });

  it('does nothing without listFiles, deleteFile or a valid seedPlanDir', async () => {
    put('gone__c.json', plan('Gone__c'));
    expect(await removeStaleSeedPlans(createNodeProjectFiles({ ...del, listFiles: undefined }), root, [], logger)).toBe(
      0
    );
    expect(await removeStaleSeedPlans(createNodeProjectFiles({ deleteFile: undefined }), root, [], logger)).toBe(0);
    expect(await removeStaleSeedPlans(createNodeProjectFiles({ ...del, seedPlanDir: '../x' }), root, [], logger)).toBe(
      0
    );
    expect(exists('gone__c.json')).toBe(true);
  });

  it('never throws when listing fails', async () => {
    const failing = createNodeProjectFiles({
      ...del,
      listFiles: async () => {
        throw new Error('boom');
      }
    });
    expect(await removeStaleSeedPlans(failing, root, [], logger)).toBe(0);
    expect(logger.warn).toHaveBeenCalled();
  });
});
