import { ILogger } from '../../../../sdk/logger';
import { messageOf } from '../../../utils/utils';
import { IProjectFiles, ProjectFileStat } from '../../../../sdk/projectFiles';
import { InsertedRecord } from './seedWriter';

/** Folder in the user's project root that holds the seed plan files. */
export const SEED_PLAN_DIR = '.seed-plan';
/** Content of the folder's own `.gitignore`: ignore everything, itself included, so plans are never committed. */
const GITIGNORE_CONTENT = '*\n';
/** Top-level marker that says a file was written by the previewer and may be rewritten. */
export const SEED_PLAN_TAG = 'preview-generated-seed-plan';
/** `Account`, `Car__c`, `ns__Car__c`. No separators, dots or empties. */
const OBJECT_NAME_RE =
  /^(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*__)?[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*(?:__[a-z]+)?$/;
/** Existing files bigger than this are never read back; treated as not ours. */
const MAX_EXISTING_BYTES = 10 * 1024 * 1024;

export const isValidObjectApiName = (name: string): boolean => OBJECT_NAME_RE.test(name);

export interface SeedPlanFile {
  [SEED_PLAN_TAG]: true;
  orgId: string;
  object: string;
  /** One entry per inserted record: its id and the generated field values. */
  records: Array<Record<string, unknown>>;
  /** Optional lookups set in a second pass, by name only (no ids). Absent when there are none. */
  deferredReferences?: Array<{ field: string; target: string }>;
}

/** Separator used by a path: backslash only for a Windows-style path with no forward slash. */
const sepOf = (p: string): string => (p.includes('\\') && !p.includes('/') ? '\\' : '/');
/** Join a folder and one child name (host-agnostic, no node deps). */
const joinPath = (dir: string, name: string): string => {
  const sep = sepOf(dir);
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
};

/** Case-insensitive file systems (win32, darwin) may report a path in a different case. */
const foldCase = (p: string): string =>
  process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p;

/**
 * Make sure `<dir>/.gitignore` (`*`) exists so seed files are never committed. Runs on
 * every write, so a folder that already exists without one gets it too. Created
 * exclusively: an existing file is never overwritten, and losing a race (EEXIST) is fine.
 * Returns false when it cannot be written.
 */
async function ensureGitignore(projectFiles: IProjectFiles, dir: string): Promise<boolean> {
  const { writeFile, statPath } = projectFiles;
  if (!writeFile || !statPath) return false;
  const file = joinPath(dir, '.gitignore');
  if (await statPath(file)) return true;
  try {
    await writeFile(file, GITIGNORE_CONTENT, { exclusive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
  }
  return true;
}

/** True when the file parses as JSON and carries the previewer's tag. */
async function isOurFile(projectFiles: IProjectFiles, file: string, size: number): Promise<boolean> {
  if (size > MAX_EXISTING_BYTES || !projectFiles.readFile) return false;
  try {
    const parsed: unknown = JSON.parse(await projectFiles.readFile(file));
    return typeof parsed === 'object' && parsed !== null && (parsed as Record<string, unknown>)[SEED_PLAN_TAG] === true;
  } catch {
    return false;
  }
}

/**
 * Write (or update) `<projectRoot>/.seed-plan/<ObjectApiName>.json` after an
 * object's records were inserted. Returns true when the file was written.
 *
 * This is the only filesystem write the seed step does, so it is strict. All
 * file IO goes through `IProjectFiles`: the write is `projectFiles.writeFile`
 * (skipped when the host does not provide it), and the checks use
 * `statPath`/`realPath` before the write:
 *
 * - the object name must be a plain API name (no separators, `..`, absolute paths);
 * - the resolved target must sit directly inside `<projectRoot>/.seed-plan/`;
 * - `.seed-plan` and the target are never symlinks (checked with lstat), and the
 *   real path of `.seed-plan` must stay under the real project root;
 * - an existing target is replaced only if it parses as JSON and has the tag;
 *   anything else is left alone with a warning;
 * - `.seed-plan/.gitignore` (content `*`) is written on every write when it is missing
 *   (exclusive create, so an existing file is never overwritten and a lost race is
 *   fine); if ours cannot be written the plan is not written;
 * - writes for one project run one at a time (an in-process queue), never overlapping;
 * - the host creates missing folders and should write atomically (temp + rename).
 *
 * Never throws; a refusal or failure is logged and returns false.
 */
export function writeSeedPlanFile(
  projectFiles: IProjectFiles,
  projectRoot: string,
  orgId: string,
  object: string,
  records: readonly InsertedRecord[],
  logger: ILogger,
  deferred: ReadonlyArray<{ field: string; target: string }> = []
): Promise<boolean> {
  // One write at a time per project: the checks and the host write of one plan never overlap another's.
  const previous = writeQueues.get(projectRoot) ?? Promise.resolve();
  const run = previous.then(() => writeOne(projectFiles, projectRoot, orgId, object, records, logger, deferred));
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  writeQueues.set(projectRoot, tail);
  void tail.then(() => {
    if (writeQueues.get(projectRoot) === tail) writeQueues.delete(projectRoot);
  });
  return run;
}

/** Tail of the write chain per project root. */
const writeQueues = new Map<string, Promise<void>>();

async function writeOne(
  projectFiles: IProjectFiles,
  projectRoot: string,
  orgId: string,
  object: string,
  records: readonly InsertedRecord[],
  logger: ILogger,
  deferred: ReadonlyArray<{ field: string; target: string }>
): Promise<boolean> {
  try {
    const { writeFile, statPath, realPath } = projectFiles;
    // A host without these cannot be guarded safely: skip rather than guess.
    if (!writeFile || !statPath || !realPath) return false;
    if (!isValidObjectApiName(object)) {
      logger.warn(`Not writing a seed plan file: "${object}" is not a valid object API name`);
      return false;
    }
    const rootStat = await statPath(projectRoot);
    if (!rootStat?.isDirectory && !rootStat?.isSymbolicLink) {
      logger.warn('Not writing a seed plan file: the project root does not exist');
      return false;
    }
    const realRoot = await realPath(projectRoot);
    const dir = joinPath(realRoot, SEED_PLAN_DIR);

    const dirStat = await statPath(dir);
    if (dirStat?.isSymbolicLink || (dirStat && !dirStat.isDirectory)) {
      logger.warn(`Not writing seed plan files: ${SEED_PLAN_DIR} is not a plain folder`);
      return false;
    }
    if (dirStat && foldCase(await realPath(dir)) !== foldCase(dir)) {
      logger.warn(`Not writing seed plan files: ${SEED_PLAN_DIR} resolves outside the project`);
      return false;
    }

    if (!(await ensureGitignore(projectFiles, dir))) return false;

    const target = joinPath(dir, `${object}.json`);

    const existing: ProjectFileStat | undefined = await statPath(target);
    if (existing) {
      if (existing.isSymbolicLink || !existing.isFile) {
        logger.warn(`Not overwriting ${SEED_PLAN_DIR}/${object}.json: it is not a regular file`);
        return false;
      }
      if (!(await isOurFile(projectFiles, target, existing.size))) {
        logger.warn(`Not overwriting ${SEED_PLAN_DIR}/${object}.json: it was not generated by the previewer`);
        return false;
      }
    }

    const body: SeedPlanFile = {
      [SEED_PLAN_TAG]: true,
      orgId,
      object,
      records: records.map(r => ({ id: r.id, ...r.values })),
      ...(deferred.length > 0 && { deferredReferences: deferred.map(({ field, target }) => ({ field, target })) })
    };
    await writeFile(target, `${JSON.stringify(body, null, 2)}\n`);
    return true;
  } catch (error) {
    logger.warn(`Could not write seed plan file for ${object}: ${messageOf(error)}`);
    return false;
  }
}
