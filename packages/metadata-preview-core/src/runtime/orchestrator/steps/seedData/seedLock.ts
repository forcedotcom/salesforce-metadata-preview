import { ILogger } from '../../../../sdk/logger';
import { IProjectFiles } from '../../../../sdk/projectFiles';
import { messageOf } from '../../../utils/utils';
import { SEED_PLAN_DIR } from './seedPlanConstants';
import { ensureGitignore, joinPath } from './seedPlanWriter';

/**
 * Lock file name, directly in `.seed-plan`. It starts with a dot, so it can never be an object plan file
 * (object names do not), and it is a `.json` file, so the host's `deleteFile` accepts it.
 */
export const SEED_LOCK_FILE = '.seed-lock.json';

export type SeedLock =
  /** Taken: the caller must call `release` when the run is over. */
  | { status: 'held'; release: () => Promise<void> }
  /** Another run holds a fresh lock: do not seed. */
  | { status: 'busy' }
  /** No lock could be used (host cannot, or an unexpected error): seed as if there were none. */
  | { status: 'none' };

const NONE: SeedLock = { status: 'none' };

/** Milliseconds since the lock was started, or undefined when the file is missing, unreadable or has no timestamp. */
async function ageOf(projectFiles: IProjectFiles, file: string, now: number): Promise<number | undefined> {
  try {
    const parsed: unknown = JSON.parse(await projectFiles.readFile!(file, { maxBytes: 1024 }));
    const startedAt = (parsed as { startedAt?: unknown } | null)?.startedAt;
    return typeof startedAt === 'number' && Number.isFinite(startedAt) ? now - startedAt : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Take `<projectRoot>/.seed-plan/.seed-lock.json` so two previews of the same project do not seed at once
 * (concurrency only). It does NOT recover anything: ids lost in a crash between inserting an object's rows
 * and its plan write stay lost, whether or not a lock was held.
 *
 * Only `IProjectFiles` is used: an exclusive `writeFile` creates it (content: `{ "startedAt": <ms> }`),
 * `readFile` reads the timestamp, `deleteFile` removes a stale one and releases. A host without
 * `writeFile`, `readFile`, `deleteFile` or `statPath`, and a missing project root, get no lock (`none`).
 * The host must honor `exclusive`: one that ignores it overwrites a live lock without noticing.
 *
 * A lock younger than `staleAfterMs` is busy. An older one, or one that cannot be read (no JSON, no
 * timestamp), is deleted and taken once; if that loses a race, the run is busy. A lock created by another
 * run a moment ago whose content is not written yet reads as unreadable (tiny window, accepted).
 * `.seed-plan/.gitignore` is made first, so a lock is never committed.
 *
 * Release never throws. A lock older than `staleAfterMs` can be taken by another run while this one still
 * works (e.g. a step with no timeout); release then removes that run's lock. Accepted: the step timeout is
 * the same as `staleAfterMs`, so a normal run ends before its lock goes stale.
 */
export async function acquireSeedLock(
  projectFiles: IProjectFiles,
  projectRoot: string | undefined,
  logger: ILogger,
  staleAfterMs: number,
  now: () => number = Date.now
): Promise<SeedLock> {
  const { writeFile, readFile, deleteFile, statPath } = projectFiles;
  if (!projectRoot || !writeFile || !readFile || !deleteFile || !statPath) return NONE;
  const dir = joinPath(projectRoot, SEED_PLAN_DIR);
  const file = joinPath(dir, SEED_LOCK_FILE);
  try {
    if (!(await ensureGitignore(projectFiles, dir))) return NONE;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeFile(file, JSON.stringify({ startedAt: now() }), { exclusive: true });
        return {
          status: 'held',
          release: async () => {
            try {
              await deleteFile(file);
            } catch (error) {
              logger.warn(`Could not remove the seed lock: ${messageOf(error)}`);
            }
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      }
      const age = await ageOf(projectFiles, file, now());
      // Fresh: younger than the timeout (a timestamp far in the future counts as stale, not as held forever).
      if (age !== undefined && Math.abs(age) < staleAfterMs) return { status: 'busy' };
      logger.warn('Taking over a stale or unreadable seed lock');
      await deleteFile(file);
    }
    return { status: 'busy' };
  } catch (error) {
    logger.warn(`Could not use the seed lock; seeding without it: ${messageOf(error)}`);
    return NONE;
  }
}
