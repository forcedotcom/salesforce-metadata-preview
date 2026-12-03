import * as path from 'node:path';

/** Folder under the project root that holds the seed plan files. Given to the SDK as `IProjectFiles.seedPlanDir`. */
export const SEED_PLAN_DIR = '.seed-plan';

/**
 * True only for a path inside `<projectRoot>/.seed-plan/` (the previewer writes
 * these itself, so they must not mark the org dirty). A `.seed-plan` segment
 * anywhere else (e.g. a user's `staticresources/.seed-plan/`) does not match.
 * Paths are resolved and compared with the platform's rules: both separators,
 * trailing separators, `..` escapes and sibling prefixes (`proj-other/`) are
 * handled; comparison is case-insensitive on win32 and darwin, case-sensitive
 * elsewhere.
 */
export const isSeedPlanPath = (
  fsPath: string | undefined,
  projectRoot: string | undefined,
  platform: NodeJS.Platform = process.platform
): boolean => {
  if (!fsPath || !projectRoot) return false;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const norm = (s: string): string => (caseInsensitive ? p.resolve(s).toLowerCase() : p.resolve(s));
  const rel = p.relative(norm(p.join(projectRoot, SEED_PLAN_DIR)), norm(fsPath));
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel);
};
