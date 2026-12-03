import { SEED_PLAN_DIR, isSeedPlanPath } from '../src/seedPlanPath';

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
