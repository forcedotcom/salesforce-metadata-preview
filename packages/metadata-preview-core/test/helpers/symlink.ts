import { symlinkSync } from 'node:fs';

/**
 * Create a symlink, or report that the host cannot. Windows needs a privilege (or developer
 * mode) to create symlinks and throws EPERM otherwise; some file systems throw ENOSYS/ENOTSUP.
 * Returns false in those cases so the caller can return early (a skip, not a failure); any
 * other error is rethrown.
 */
export const trySymlink = (target: string, linkPath: string, type?: 'dir' | 'file'): boolean => {
  try {
    symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'ENOSYS' || code === 'ENOTSUP' || code === 'EACCES') {
      process.stderr.write(`skipping symlink assertions: cannot create symlinks here (${code})\n`);
      return false;
    }
    throw error;
  }
};
