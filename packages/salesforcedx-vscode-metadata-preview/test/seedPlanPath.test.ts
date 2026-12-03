import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { SEED_PLAN_DIR, createSeedPlanMatcher, isSeedPlanPath } from '../src/seedPlanPath';

describe('isSeedPlanPath', () => {
  it('uses the .seed-plan folder name', () => {
    expect(SEED_PLAN_DIR).toBe('.seed-plan');
  });

  const root = '/ws/proj';
  it.each([
    ['/ws/proj/.seed-plan/Account.json', true],
    ['/ws/proj/.seed-plan/', true],
    ['/ws/proj/.seed-plan/sub/x.json', true],
    ['/ws/proj/force-app/main/default/staticresources/.seed-plan/x', false],
    ['/ws/proj/other/.seed-plan/x', false],
    ['/ws/proj-other/.seed-plan/x', false],
    ['/ws/proj/.seed-plan-extra/x', false],
    ['/ws/proj/.seed-plan/../force-app/A.cls', false],
    ['/ws/proj/force-app/A.cls', false]
  ])('linux %s -> %s', (p, expected) => {
    expect(isSeedPlanPath(p, root, 'linux')).toBe(expected);
  });

  it('linux is case-sensitive', () => {
    expect(isSeedPlanPath('/ws/proj/.SEED-PLAN/x', root, 'linux')).toBe(false);
  });

  it('darwin is case-insensitive', () => {
    expect(isSeedPlanPath('/WS/Proj/.Seed-Plan/x', root, 'darwin')).toBe(true);
    expect(isSeedPlanPath('/WS/Proj-Other/.seed-plan/x', root, 'darwin')).toBe(false);
  });

  it('win32 handles backslashes, drive-letter case and trailing separators', () => {
    const wroot = 'C:\\ws\\proj\\';
    expect(isSeedPlanPath('c:\\ws\\proj\\.seed-plan\\Account.json', wroot, 'win32')).toBe(true);
    expect(isSeedPlanPath('c:/ws/proj/.seed-plan/Account.json', wroot, 'win32')).toBe(true);
    expect(isSeedPlanPath('C:\\ws\\proj\\staticresources\\.seed-plan\\x', wroot, 'win32')).toBe(false);
    expect(isSeedPlanPath('C:\\ws\\proj-other\\.seed-plan\\x', wroot, 'win32')).toBe(false);
    expect(isSeedPlanPath('D:\\ws\\proj\\.seed-plan\\x', wroot, 'win32')).toBe(false);
  });

  it('win32 root with a trailing separator and mixed separators in the path', () => {
    expect(isSeedPlanPath('C:\\ws\\proj/.seed-plan/x', 'C:\\ws\\proj', 'win32')).toBe(true);
    expect(isSeedPlanPath('C:\\ws\\proj\\.seed-plan\\..\\x', 'C:\\ws\\proj', 'win32')).toBe(false);
  });

  it('does not match a .seed-plan file with a similar name or a path above the root', () => {
    expect(isSeedPlanPath('/ws/proj/.seed-plan.json', root, 'linux')).toBe(false);
    expect(isSeedPlanPath('/ws', root, 'linux')).toBe(false);
  });

  it('returns false for missing inputs', () => {
    expect(isSeedPlanPath(undefined, root, 'linux')).toBe(false);
    expect(isSeedPlanPath('/ws/proj/.seed-plan/x', undefined, 'linux')).toBe(false);
  });
});

// A symlink needs elevated rights on Windows, so these run on macOS and Linux only.
(process.platform === 'win32' ? describe.skip : describe)('createSeedPlanMatcher with a symlinked root', () => {
  let base: string;
  let real: string;
  let link: string;
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'seed-plan-link-')));
    real = path.join(base, 'real');
    link = path.join(base, 'link');
    fs.mkdirSync(real);
    fs.symlinkSync(real, link, 'dir');
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it('matches plan paths under the raw root and under its real path', async () => {
    const m = createSeedPlanMatcher(() => link);
    await m.prime();
    expect(m.isSeedPlan(path.join(link, '.seed-plan', 'Account.json'))).toBe(true);
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'Account.json'))).toBe(true);
  });

  it('does not match other paths under either form', async () => {
    const m = createSeedPlanMatcher(() => link);
    await m.prime();
    expect(m.isSeedPlan(path.join(link, 'force-app', '.seed-plan', 'x'))).toBe(false);
    expect(m.isSeedPlan(path.join(real, 'force-app', 'A.cls'))).toBe(false);
    expect(m.isSeedPlan(path.join(base, 'real-other', '.seed-plan', 'x'))).toBe(false);
  });

  it('resolves the real path once per root', async () => {
    const realPath = jest.fn(async (p: string) => fs.realpathSync(p));
    const m = createSeedPlanMatcher(() => link, realPath);
    await m.prime();
    m.isSeedPlan(path.join(real, '.seed-plan', 'a'));
    m.isSeedPlan(path.join(real, '.seed-plan', 'b'));
    await m.prime();
    expect(realPath).toHaveBeenCalledTimes(1);
  });

  it('checks the raw root only until the real path is known', () => {
    const m = createSeedPlanMatcher(() => link);
    expect(m.isSeedPlan(path.join(link, '.seed-plan', 'a'))).toBe(true);
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'a'))).toBe(false);
  });

  it('tries the real path again after it was rejected', async () => {
    const realPath = jest
      .fn<Promise<string>, [string]>()
      .mockRejectedValueOnce(new Error('ENOENT'))
      .mockImplementation(async p => fs.realpathSync(p));
    const m = createSeedPlanMatcher(() => link, realPath);
    await m.prime();
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'a'))).toBe(false);
    await m.prime();
    expect(realPath).toHaveBeenCalledTimes(2);
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'a'))).toBe(true);
  });

  it('falls back to the raw root when the real path cannot be resolved', async () => {
    const m = createSeedPlanMatcher(
      () => link,
      async () => {
        throw new Error('ENOENT');
      }
    );
    await m.prime();
    expect(m.isSeedPlan(path.join(link, '.seed-plan', 'a'))).toBe(true);
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'a'))).toBe(false);
  });

  it('follows a changed root and returns false with no root', async () => {
    let root: string | undefined = link;
    const m = createSeedPlanMatcher(() => root);
    await m.prime();
    root = undefined;
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'a'))).toBe(false);
    root = real;
    await m.prime();
    expect(m.isSeedPlan(path.join(real, '.seed-plan', 'a'))).toBe(true);
  });
});
