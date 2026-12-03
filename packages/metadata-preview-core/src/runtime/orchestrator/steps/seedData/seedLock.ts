import { ILogger } from '../../../../sdk/logger';
import { IProjectFiles } from '../../../../sdk/projectFiles';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { ensureGitignore, isValidPlanDirName, joinPath } from './seedPlanWriter';

/**
 * Lock file name, directly in `.seed-plan`. It starts with a dot, so it can never be an object plan file
 * (object names do not), and it is a `.json` file, so the host's `deleteFile` accepts it.
 */
export const SEED_LOCK_FILE = '.seed-lock.json';

export type SeedLock =
  /** Taken: the caller must call `release` when the run is over. */
  | { status: 'held'; release: () => Promise<void> }
  /** Do not seed: another run holds a fresh lock, or (`reason` set) the lock file could not be used. */
  | { status: 'busy'; reason?: string }
  /** No lock could be used (host cannot, or an unexpected error): seed as if there were none. */
  | { status: 'none' };

const NONE: SeedLock = { status: 'none' };

/** Lock file errors worth a short retry (Windows locks, delete-pending files, scanners); same codes as the host's rename retry. */
const LOCK_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Tries in all for the exclusive write and the stale-lock delete; the wait before each retry doubles (50, 100 ms). */
const LOCK_TRIES = 3;
const LOCK_RETRY_DELAY_MS = 50;

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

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
 * Take `<projectRoot>/<seedPlanDir>/.seed-lock.json` so two previews of the same project do not seed at once
 * (concurrency only). It does NOT recover anything: ids lost in a crash between inserting an object's rows
 * and its plan write stay lost, whether or not a lock was held.
 *
 * Only `IProjectFiles` is used: an exclusive `writeFile` creates it (content: `{ "startedAt": <ms> }`),
 * `readFile` reads the timestamp, `deleteFile` removes a stale one and releases. A host without
 * `writeFile`, `readFile`, `deleteFile`, `statPath` or a valid `seedPlanDir`, and a missing project root, get no lock (`none`).
 * The host must honor `exclusive`: one that ignores it overwrites a live lock without noticing.
 *
 * A lock younger than `staleAfterMs` is busy. An older one, or one that cannot be read (no JSON, no
 * timestamp), is read once more just before it is deleted (busy if it is fresh by then), then deleted and
 * taken once; if that loses a race (the exclusive write fails EEXIST), the run is busy. A lock created by
 * another run a moment ago whose content is not written yet reads as unreadable (tiny window, accepted).
 * Remaining window: two runs that both re-read the same stale lock, where one deletes and creates before
 * the other deletes, can both hold a lock. The worst case is a duplicate seed in a disposable preview org.
 * `<seedPlanDir>/.gitignore` is made first, so a lock is never committed.
 *
 * Retry then skip applies ONLY to transient lock file errors (EPERM, EBUSY, EACCES) on the exclusive write or
 * the stale-lock delete: 3 tries with a short backoff, then the run is skipped (`busy` with a `reason`, a
 * warning is logged) instead of seeding without a lock; the next preview tries again. Any other unexpected
 * error keeps the old behavior: no lock (`none`) and the run seeds as if there were none.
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
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = defaultSleep
): Promise<SeedLock> {
  // Called as methods (not destructured): a host's methods may use `this`.
  if (
    !projectRoot ||
    !projectFiles.writeFile ||
    !projectFiles.readFile ||
    !projectFiles.deleteFile ||
    !projectFiles.statPath
  )
    return NONE;
  const planDirName = projectFiles.seedPlanDir;
  if (planDirName === undefined || !isValidPlanDirName(planDirName)) return NONE;
  const dir = joinPath(projectRoot, planDirName);
  const file = joinPath(dir, SEED_LOCK_FILE);
  // Set when a transient error outlasted the retries; the catch below then skips the run instead of seeding unlocked.
  let unavailable = false;
  const retry = async <T>(operation: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await operation();
      } catch (error) {
        const code = (error as { code?: string } | undefined)?.code;
        if (!LOCK_RETRY_CODES.has(code ?? '')) throw error;
        if (attempt >= LOCK_TRIES) {
          unavailable = true;
          throw error;
        }
        await sleep(LOCK_RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  };
  const isFresh = (age: number | undefined): boolean => age !== undefined && Math.abs(age) < staleAfterMs;
  try {
    if (!(await ensureGitignore(projectFiles, dir, planDirName, logger))) return NONE;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await retry(() => projectFiles.writeFile!(file, JSON.stringify({ startedAt: now() }), { exclusive: true }));
        return {
          status: 'held',
          release: async () => {
            try {
              await projectFiles.deleteFile!(file);
            } catch (error) {
              logger.warn(`Could not remove the seed lock: ${scrubSecrets(messageOf(error))}`);
            }
          }
        };
      } catch (error) {
        if ((error as { code?: string } | undefined)?.code !== 'EEXIST') throw error;
      }
      // Fresh: younger than the timeout (a timestamp far in the future counts as stale, not as held forever).
      if (isFresh(await ageOf(projectFiles, file, now()))) return { status: 'busy' };
      logger.warn('Taking over a stale or unreadable seed lock');
      // Read again just before the delete: another run may have replaced the lock since the read above.
      if (isFresh(await ageOf(projectFiles, file, now()))) return { status: 'busy' };
      await retry(() => projectFiles.deleteFile!(file));
    }
    return { status: 'busy' };
  } catch (error) {
    if (unavailable) {
      const reason = `The seed lock file cannot be used (${scrubSecrets(messageOf(error))})`;
      logger.warn(`${reason}; skipping data seeding for this preview, the next preview tries again`);
      return { status: 'busy', reason };
    }
    logger.warn(`Could not use the seed lock; seeding without it: ${scrubSecrets(messageOf(error))}`);
    return NONE;
  }
}
