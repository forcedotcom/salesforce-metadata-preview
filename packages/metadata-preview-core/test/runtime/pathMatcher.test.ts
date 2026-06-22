import { matchPattern } from '../../src/runtime/pathMatcher';

describe('matchPattern', () => {
  it('matches **/*.ext patterns at any depth', () => {
    expect(matchPattern('/force-app/main/default/classes/MyClass.cls', '**/*.cls')).toBe(true);
    expect(matchPattern('/MyClass.cls', '**/*.cls')).toBe(true);
    expect(matchPattern('/MyClass.txt', '**/*.cls')).toBe(false);
  });

  it('matches **/<suffix> patterns at any depth', () => {
    expect(matchPattern('/force-app/main/default/foo/bar.flow-meta.xml', '**/bar.flow-meta.xml')).toBe(true);
    expect(matchPattern('/baz.flow-meta.xml', '**/baz.flow-meta.xml')).toBe(true);
    expect(matchPattern('/x.flow-meta.xml', '**/y.flow-meta.xml')).toBe(false);
  });

  it('exact matches non-glob patterns', () => {
    expect(matchPattern('/exact/path.cls', '/exact/path.cls')).toBe(true);
    expect(matchPattern('/exact/path.cls', '/different/path.cls')).toBe(false);
  });

  it('normalizes Windows-style backslashes to forward slashes', () => {
    expect(matchPattern('C:\\force-app\\main\\classes\\MyClass.cls', '**/*.cls')).toBe(true);
  });
});
