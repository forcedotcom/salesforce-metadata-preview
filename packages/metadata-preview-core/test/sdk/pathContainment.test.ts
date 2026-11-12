import * as path from 'node:path';
import { isPathInside } from '../../src/sdk/pathContainment';

describe('isPathInside', () => {
  describe('win32 rules (run from any host)', () => {
    const inside = (root: string, file: string): boolean => isPathInside(root, file, path.win32);

    it('ignores drive-letter and name case', () => {
      expect(inside('C:\\proj', 'c:\\Proj\\x.cls')).toBe(true);
      expect(inside('c:\\PROJ\\force-app', 'C:\\proj\\Force-App\\classes\\A.cls')).toBe(true);
    });

    it('handles trailing separators on either side', () => {
      expect(inside('C:\\proj\\', 'C:\\proj\\x.cls')).toBe(true);
      expect(inside('C:\\proj\\\\', 'C:\\proj\\a\\b.cls')).toBe(true);
      expect(inside('C:\\proj', 'C:\\proj\\a\\')).toBe(true);
    });

    it('handles mixed separators', () => {
      expect(inside('C:\\proj\\force-app', 'C:/proj/force-app/classes/A.cls')).toBe(true);
      expect(inside('C:/proj/force-app', 'C:\\proj\\force-app\\classes\\A.cls')).toBe(true);
    });

    it('accepts the root itself and a drive root', () => {
      expect(inside('C:\\proj', 'C:\\proj')).toBe(true);
      expect(inside('C:\\', 'C:\\proj\\x.cls')).toBe(true);
    });

    it('rejects a sibling that shares a prefix, a parent and a dotdot escape', () => {
      expect(inside('C:\\proj', 'C:\\proj-other\\x.cls')).toBe(false);
      expect(inside('C:\\proj', 'C:\\x.cls')).toBe(false);
      expect(inside('C:\\proj', 'C:\\proj\\..\\other\\x.cls')).toBe(false);
      expect(inside('C:\\proj', 'C:/proj/../other/x.cls')).toBe(false);
    });

    it('rejects another drive and a UNC path', () => {
      expect(inside('C:\\proj', 'D:\\proj\\x.cls')).toBe(false);
      expect(inside('C:\\proj', '\\\\server\\share\\proj\\x.cls')).toBe(false);
    });

    it('keeps names that merely start with two dots', () => {
      expect(inside('C:\\proj', 'C:\\proj\\..hidden\\x.cls')).toBe(true);
    });
  });

  describe('posix rules (run from any host)', () => {
    const inside = (root: string, file: string): boolean => isPathInside(root, file, path.posix);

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
      expect(inside('/proj', '\\proj\\x.cls')).toBe(false);
    });
  });

  it('uses the host path rules by default', () => {
    expect(isPathInside(path.resolve('proj'), path.join(path.resolve('proj'), 'a', 'b.cls'))).toBe(true);
    expect(isPathInside(path.resolve('proj'), path.resolve('proj-other'))).toBe(false);
  });
});
