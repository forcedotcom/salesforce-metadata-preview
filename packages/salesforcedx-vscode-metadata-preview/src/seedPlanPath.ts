import * as fs from 'node:fs';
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

/**
 * Sync check for the watcher handlers. A path counts when it is inside the `.seed-plan` folder of the raw
 * project root OR of its real path (the root may be a symlink, and the watcher may report either form).
 * The real path is resolved once per root, in the background, and cached; until then only the raw root
 * is checked. A root that cannot be resolved falls back to the raw root and is tried again on the next check.
 */
export const createSeedPlanMatcher = (
  getRoot: () => string | undefined,
  realPath: (p: string) => Promise<string> = p => fs.promises.realpath(p),
  platform: NodeJS.Platform = process.platform
): { isSeedPlan: (fsPath?: string) => boolean; prime: () => Promise<void> } => {
  let cachedRoot: string | undefined;
  let real: string | undefined;
  let pending: Promise<void> = Promise.resolve();
  const prime = (): Promise<void> => {
    const root = getRoot();
    if (root === cachedRoot) return pending;
    cachedRoot = root;
    real = undefined;
    if (!root) return pending;
    pending = realPath(root).then(
      resolved => {
        if (cachedRoot === root) real = resolved;
      },
      () => {
        // Forget the root, so the next check tries again (the folder may not have existed yet).
        if (cachedRoot === root) cachedRoot = undefined;
      }
    );
    return pending;
  };
  return {
    prime,
    isSeedPlan: fsPath => {
      void prime();
      return isSeedPlanPath(fsPath, getRoot(), platform) || isSeedPlanPath(fsPath, real, platform);
    }
  };
};
