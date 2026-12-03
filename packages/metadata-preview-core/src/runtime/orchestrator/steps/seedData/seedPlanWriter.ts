import { ILogger } from '../../../../sdk/logger';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { IProjectFiles, ProjectFileStat } from '../../../../sdk/projectFiles';
import { InsertedRecord } from './seedWriter';

/** Content of the folder's own `.gitignore`: ignore everything, itself included, so plans are never committed. */
const GITIGNORE_CONTENT = '*\n';
/** Top-level marker that says a file was written by the previewer and may be rewritten. */
export const SEED_PLAN_TAG = 'preview-generated-seed-plan';
/** `Account`, `Car__c`, `ns__Car__c`. No separators, dots or empties. */
const OBJECT_NAME_RE =
  /^(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*__)?[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*(?:__[a-z]+)?$/;
/** Existing files bigger than this are never read back; treated as not ours. */
const MAX_EXISTING_BYTES = 10 * 1024 * 1024;

/** A single plain folder name: not empty, `.` or `..`, no separators, NUL or `:` (drive or stream), no edge whitespace. */
const isValidPlanDirName = (name: string): boolean =>
  name !== '' && name !== '.' && name !== '..' && !/[\\/\0:]/.test(name) && name.trim() === name;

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

/**
 * Make sure `<dir>/.gitignore` has exactly `*` so seed files are never committed. Runs on
 * every write, so a folder that already exists without one gets it too. Absent: created
 * exclusively (losing a race, EEXIST, is fine). A regular file with other content (empty
 * after an interrupted create, `!*`, user edits) is rewritten: leaving it would let a stray
 * `!*` publish the plan files. A symlink or non-regular entry is never written through.
 * Returns false when it cannot be made right.
 */
async function ensureGitignore(
  projectFiles: IProjectFiles,
  dir: string,
  planDirName: string,
  logger: ILogger
): Promise<boolean> {
  if (!projectFiles.writeFile || !projectFiles.statPath) return false;
  const file = joinPath(dir, '.gitignore');
  const existing = await projectFiles.statPath(file);
  if (existing) {
    if (existing.isSymbolicLink || !existing.isFile) {
      logger.warn(`Not writing seed plan files: ${planDirName}/.gitignore is not a regular file`);
      return false;
    }
    const current = await projectFiles.readFile?.(file).catch(() => undefined);
    // A CRLF copy of the same line is already right: keep the file's own line endings.
    if (current?.replace(/\r\n/g, '\n') !== GITIGNORE_CONTENT) await projectFiles.writeFile(file, GITIGNORE_CONTENT);
    return true;
  }
  try {
    await projectFiles.writeFile(file, GITIGNORE_CONTENT, { exclusive: true });
  } catch (error) {
    if ((error as { code?: string })?.code !== 'EEXIST') throw error;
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
 * - the host must provide `isPathInside` (it owns the case rule); without it nothing is written;
 * - the resolved target must sit directly inside `<projectRoot>/.seed-plan/`;
 * - `.seed-plan` and the target are never symlinks (checked with lstat), and the
 *   real path of `.seed-plan` must stay under the real project root;
 * - an existing target is replaced only if it parses as JSON and has the tag;
 *   anything else is left alone with a warning;
 * - `.seed-plan/.gitignore` always ends up with the content `*`: created exclusively when
 *   missing (a lost race is fine), rewritten when it is a regular file with other content,
 *   never written through when it is a symlink or not a regular file; if it cannot be made
 *   right the plan is not written;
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
  // Keyed by the root with one separator and no trailing one, so `C:\p`, `C:/p` and `C:/p/` share a queue.
  const key = projectRoot.replace(/[\\/]+/g, '/').replace(/\/$/, '');
  const previous = writeQueues.get(key) ?? Promise.resolve();
  const run = previous.then(() => writeOne(projectFiles, projectRoot, orgId, object, records, logger, deferred));
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  writeQueues.set(key, tail);
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key);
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
    const planDirName = projectFiles.seedPlanDir;
    // A host without these cannot be guarded safely: skip rather than guess.
    if (!projectFiles.writeFile || !projectFiles.statPath || !projectFiles.realPath || !projectFiles.isPathInside)
      return false;
    if (planDirName === undefined || !isValidPlanDirName(planDirName)) {
      logger.warn('Not writing seed plan files: the host gave no valid seedPlanDir (one plain folder name)');
      return false;
    }
    if (!isValidObjectApiName(object)) {
      logger.warn(`Not writing a seed plan file: "${object}" is not a valid object API name`);
      return false;
    }
    const rootStat = await projectFiles.statPath(projectRoot);
    if (!rootStat?.isDirectory && !rootStat?.isSymbolicLink) {
      logger.warn('Not writing a seed plan file: the project root does not exist');
      return false;
    }
    const realRoot = await projectFiles.realPath(projectRoot);
    const dir = joinPath(realRoot, planDirName);

    const dirStat = await projectFiles.statPath(dir);
    if (dirStat?.isSymbolicLink || (dirStat && !dirStat.isDirectory)) {
      logger.warn(`Not writing seed plan files: ${planDirName} is not a plain folder`);
      return false;
    }
    // The host decides path equality (it knows the file system's case rule): inside both ways means same path.
    if (dirStat) {
      const realDir = await projectFiles.realPath(dir);
      if (!(projectFiles.isPathInside(dir, realDir) && projectFiles.isPathInside(realDir, dir))) {
        logger.warn(`Not writing seed plan files: ${planDirName} resolves outside the project`);
        return false;
      }
    }

    if (!(await ensureGitignore(projectFiles, dir, planDirName, logger))) return false;

    const target = joinPath(dir, `${object}.json`);

    const existing: ProjectFileStat | undefined = await projectFiles.statPath(target);
    if (existing) {
      if (existing.isSymbolicLink || !existing.isFile) {
        logger.warn(`Not overwriting ${planDirName}/${object}.json: it is not a regular file`);
        return false;
      }
      if (!(await isOurFile(projectFiles, target, existing.size))) {
        logger.warn(`Not overwriting ${planDirName}/${object}.json: it was not generated by the previewer`);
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
    await projectFiles.writeFile(target, `${JSON.stringify(body, null, 2)}\n`);
    return true;
  } catch (error) {
    logger.warn(`Could not write seed plan file for ${object}: ${scrubSecrets(messageOf(error))}`);
    return false;
  }
}
