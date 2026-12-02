import { ILogger } from '../../../../sdk/logger';
import { messageOf } from '../../../utils/utils';
import { IProjectFiles, ProjectFileStat } from '../../../../sdk/projectFiles';
import { SEED_SCHEMA_VERSION } from './seedFingerprint';
import { SEED_PLAN_DIR } from './seedPlanConstants';
import { SeedRecord } from './seedTypes';

/** Content of the folder's own `.gitignore`: ignore everything, itself included, so plans are never committed. */
const GITIGNORE_CONTENT = '*\n';
/** Top-level marker that says a file was written by the previewer and may be rewritten. */
export const SEED_PLAN_TAG = 'preview-generated-seed-plan';
/** `Account`, `Car__c`, `ns__Car__c`. No separators, dots or empties. */
const OBJECT_NAME_RE =
  /^(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*__)?[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*(?:__[a-z]+)?$/;
/** Existing files bigger than this are never read back; treated as not ours. Also passed to the host as the read cap. */
const MAX_EXISTING_BYTES = 10 * 1024 * 1024;
/** A 15 or 18 character org id (`00D...`). */
const ORG_ID_RE = /^00D(?:[a-zA-Z0-9]{12}|[a-zA-Z0-9]{15})$/;
/** A 15 or 18 character Salesforce record id. */
const RECORD_ID_RE = /^(?:[a-zA-Z0-9]{15}|[a-zA-Z0-9]{18})$/;

export const isValidObjectApiName = (name: string): boolean => OBJECT_NAME_RE.test(name);

/** One inserted record: its id in the org and the field values that were sent (keys sorted on write). */
export interface SeedPlanRecord {
  id: string;
  values: SeedRecord;
}

/**
 * An optional lookup set in a second pass, by name only (no ids). In a plan file the list is what is still
 * to be set: all of them when the rows are written, then only the ones that did not link (none when all did).
 */
export interface SeedPlanDeferredReference {
  field: string;
  target: string;
}

export interface SeedPlanFile {
  [SEED_PLAN_TAG]: true;
  version: number;
  object: string;
  orgId: string;
  fingerprint: string;
  /** Only successfully inserted rows. */
  records: SeedPlanRecord[];
  /** Absent when there are none. */
  deferredReferences?: SeedPlanDeferredReference[];
}

/** What the caller supplies for one object's plan; the tag and version are added on write. */
export type SeedPlanInput = Omit<
  SeedPlanFile,
  typeof SEED_PLAN_TAG | 'version' | 'deferredReferences' | 'fingerprint'
> & {
  /** Absent while the plan is in progress (see `inProgress`); the final write adds it. */
  fingerprint?: string;
  /**
   * True from before the rows go in (the pending marker: no records, no fingerprint) until every row
   * went in. The final write adds the fingerprint and drops the flag in one go, so a plan with records
   * and no flag is a complete one. A same-org plan left in progress is topped up by the next run.
   */
  inProgress?: boolean;
  deferredReferences?: ReadonlyArray<SeedPlanDeferredReference>;
};

/** Copy with keys sorted at every level, so rewrites never show fake diffs. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)])
    );
  }
  return value;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * Why a stored plan is corrupted, or undefined when it is fine: an org id that is present but
 * invalid. A bad record id does not corrupt the plan; the reader drops just that record.
 *
 * Known limits, on purpose: ids are only format-checked, never looked up in the org (no org
 * reads), so a record deleted in the org later is not detected; a lookup to it or an update by
 * its id can fail and the row is reported as failed. A corrupted plan is deleted and replaced by
 * a fresh one; rows created earlier stay in the org (the step never deletes records), so
 * regenerating can leave duplicates.
 */
function corruptionOf(plan: Record<string, unknown>): string | undefined {
  const orgId = str(plan.orgId);
  return orgId !== undefined && !ORG_ID_RE.test(orgId) ? 'its org id is not valid' : undefined;
}

/** The path with every backslash turned into a forward slash, for separator checks and comparisons. */
const slashed = (p: string): string => p.replace(/\\/g, '/');
/** A drive-letter (`C:/`) or UNC (`//host`) path, once slashed. */
const isWindowsPath = (p: string): boolean => /^(?:[A-Za-z]:\/|\/\/)/.test(slashed(p));
/** Separator used by a path: backslash for a Windows-style path (even with mixed separators), else forward slash. */
const sepOf = (p: string): string => (p.includes('\\') && (!p.includes('/') || isWindowsPath(p)) ? '\\' : '/');
/** Join a folder and one child name (host-agnostic, no node deps). */
export const joinPath = (dir: string, name: string): string => {
  const sep = sepOf(dir);
  return /[\\/]$/.test(dir) ? dir + name : dir + sep + name;
};

/** Case-insensitive file systems (win32, darwin) may report a path in a different case. */
const foldCase = (p: string): string =>
  process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p;
/** Same path, ignoring separator style (and case where the file system ignores it). */
const samePath = (a: string, b: string): boolean => foldCase(slashed(a)) === foldCase(slashed(b));

/**
 * Make sure `<dir>/.gitignore` (`*`) exists so seed files are never committed. Runs on
 * every write, so a folder that already exists without one gets it too. Created
 * exclusively: an existing file is never overwritten, and losing a race (EEXIST) is fine.
 * Returns false when it cannot be written.
 */
export async function ensureGitignore(projectFiles: IProjectFiles, dir: string): Promise<boolean> {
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

/** The parsed content when the file is JSON and carries the previewer's tag; otherwise undefined. */
async function readOurFile(
  projectFiles: IProjectFiles,
  file: string,
  size: number
): Promise<Record<string, unknown> | undefined> {
  if (size > MAX_EXISTING_BYTES || !projectFiles.readFile) return undefined;
  try {
    const parsed: unknown = JSON.parse(await projectFiles.readFile(file, { maxBytes: MAX_EXISTING_BYTES }));
    return typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)[SEED_PLAN_TAG] === true
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

interface PlanLocation {
  dir: string;
  target: string;
  /** Stat of the target, when it exists. */
  existing?: ProjectFileStat;
  /** Parsed content of the existing tagged file (read once, here). */
  content?: Record<string, unknown>;
}

/**
 * The guarded part shared by read and write: valid name, plain `.seed-plan`
 * folder inside the real project root, target directly inside it and a regular,
 * tagged file when it exists. Read-only checks through the host's
 * `statPath`/`realPath`. Undefined (with a warning) on any refusal.
 */
async function locatePlan(
  projectFiles: IProjectFiles,
  projectRoot: string,
  object: string,
  logger: ILogger,
  verb: string
): Promise<PlanLocation | undefined> {
  const { statPath, realPath } = projectFiles;
  // A host without these cannot be guarded safely: skip rather than guess.
  if (!statPath || !realPath) return undefined;
  if (!isValidObjectApiName(object)) {
    logger.warn(`Not ${verb} a seed plan file: "${object}" is not a valid object API name`);
    return undefined;
  }
  const rootStat = await statPath(projectRoot);
  if (!rootStat?.isDirectory && !rootStat?.isSymbolicLink) {
    logger.warn(`Not ${verb} a seed plan file: the project root does not exist`);
    return undefined;
  }
  const realRoot = await realPath(projectRoot);
  // A root that is a symlink to a file passes the check above; the real path must be a folder.
  if (!(await statPath(realRoot))?.isDirectory) {
    logger.warn(`Not ${verb} a seed plan file: the project root is not a folder`);
    return undefined;
  }
  const dir = joinPath(realRoot, SEED_PLAN_DIR);

  const dirStat = await statPath(dir);
  if (dirStat?.isSymbolicLink || (dirStat && !dirStat.isDirectory)) {
    logger.warn(`Not ${verb} seed plan files: ${SEED_PLAN_DIR} is not a plain folder`);
    return undefined;
  }
  if (dirStat && !samePath(await realPath(dir), dir)) {
    logger.warn(`Not ${verb} seed plan files: ${SEED_PLAN_DIR} resolves outside the project`);
    return undefined;
  }

  // The name check above keeps `<object>.json` a single plain segment directly inside `dir`.
  // Lower-cased, so `Account` and `account` are one file on case-insensitive file systems.
  const fileName = `${object.toLowerCase()}.json`;
  const target = joinPath(dir, fileName);

  const existing: ProjectFileStat | undefined = dirStat ? await statPath(target) : undefined;
  let content: Record<string, unknown> | undefined;
  if (existing) {
    if (existing.isSymbolicLink || !existing.isFile) {
      logger.warn(`Not ${verb} ${SEED_PLAN_DIR}/${fileName}: it is not a regular file`);
      return undefined;
    }
    content = await readOurFile(projectFiles, target, existing.size);
    if (!content) {
      logger.warn(`Not ${verb} ${SEED_PLAN_DIR}/${fileName}: it was not generated by the previewer`);
      return undefined;
    }
  }
  return { dir, target, existing, content };
}

/**
 * Write (or update in place) `<projectRoot>/.seed-plan/<ObjectApiName>.json` after an
 * object's records were inserted. Returns true when the file was written.
 * Nothing is written for an object with zero records, except the pending marker (`inProgress`, written
 * before the rows go in); the caller passes only successfully inserted rows. Field keys in each record are sorted.
 *
 * Update semantics: when a tagged file already exists, its parsed JSON is the
 * base. Unknown top-level keys are kept (existing key order is preserved, new
 * keys are appended). The known fields (`version`, `object`, `orgId`,
 * `fingerprint`, `inProgress`, `records`) take the current run's values, and
 * `deferredReferences` is set when non-empty and removed when empty. `records`
 * is replaced as given; the caller merges same-org records beforehand. A corrupted
 * existing file (see `corruptionOf`) is not merged: it is deleted (when the host has
 * `deleteFile`) and the new plan is written from scratch.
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
 * - an existing target is updated only if it parses as JSON and has the tag;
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
  plan: SeedPlanInput,
  logger: ILogger
): Promise<boolean> {
  // One write at a time per project: the checks and the host write of one plan never overlap another's.
  const previous = writeQueues.get(projectRoot) ?? Promise.resolve();
  const run = previous.then(() => writeOne(projectFiles, projectRoot, plan, logger));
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
  plan: SeedPlanInput,
  logger: ILogger
): Promise<boolean> {
  try {
    const { writeFile } = projectFiles;
    if (!writeFile || (plan.records.length === 0 && !plan.inProgress)) return false;
    const location = await locatePlan(projectFiles, projectRoot, plan.object, logger, 'writing');
    if (!location) return false;
    if (!(await ensureGitignore(projectFiles, location.dir))) return false;

    const deferred = plan.deferredReferences ?? [];
    // A corrupted file is replaced from scratch: nothing of it (not even unknown keys) is carried over.
    // It is deleted first, so if the write below fails or hangs no stale plan is left behind. A host
    // without `deleteFile` falls back to the full overwrite of the next successful write.
    // `location.target` already passed the plan guards, so this only ever deletes a plan file.
    const corrupted = location.content ? corruptionOf(location.content) : undefined;
    if (corrupted) {
      logger.warn(`Replacing corrupted plan ${SEED_PLAN_DIR}/${plan.object.toLowerCase()}.json: ${corrupted}`);
      await projectFiles.deleteFile?.(location.target);
    }
    const body: Record<string, unknown> = corrupted ? {} : { ...location.content };
    body[SEED_PLAN_TAG] = true;
    body.version = SEED_SCHEMA_VERSION;
    body.object = plan.object;
    body.orgId = plan.orgId;
    if (plan.fingerprint === undefined) delete body.fingerprint;
    else body.fingerprint = plan.fingerprint;
    if (plan.inProgress) body.inProgress = true;
    else delete body.inProgress;
    body.records = plan.records.map(r => ({ id: r.id, values: sortKeys(r.values) as SeedRecord }));
    if (deferred.length > 0) body.deferredReferences = deferred.map(({ field, target }) => ({ field, target }));
    else delete body.deferredReferences;
    await writeFile(location.target, `${JSON.stringify(body, null, 2)}\n`);
    return true;
  } catch (error) {
    logger.warn(`Could not write seed plan file for ${plan.object}: ${messageOf(error)}`);
    return false;
  }
}

/** A stored plan as read back. Fields written by older or hand-edited files may be missing. */
export interface StoredSeedPlan {
  version?: number;
  object: string;
  orgId?: string;
  fingerprint?: string;
  /** True when the run that wrote this plan did not finish the object (see `SeedPlanInput.inProgress`). False when absent. */
  inProgress?: boolean;
  records: SeedPlanRecord[];
  /** Lookups still to set on this object's rows (not yet linked, or a link failed). Empty for older files. */
  deferredReferences?: SeedPlanDeferredReference[];
}

/**
 * Read `<projectRoot>/.seed-plan/<Object>.json` with the same guards as the
 * writer (name, containment, symlinks, size cap, tag). Undefined when there is no
 * usable plan: missing, refused, unreadable, not JSON, or corrupted (an org id that is present but
 * invalid; one warning). A record without a valid 15 or 18 character id, a non-object record
 * and a record without an object `values` are dropped; one warning gives the count dropped for a bad id.
 * Never throws.
 */
export async function readSeedPlanFile(
  projectFiles: IProjectFiles,
  projectRoot: string,
  object: string,
  logger: ILogger
): Promise<StoredSeedPlan | undefined> {
  try {
    if (!projectFiles.readFile) return undefined;
    const location = await locatePlan(projectFiles, projectRoot, object, logger, 'reading');
    if (!location?.existing) return undefined;
    const parsed = location.content;
    if (!parsed) return undefined;
    const corrupted = corruptionOf(parsed);
    if (corrupted) {
      logger.warn(`Ignoring corrupted plan ${SEED_PLAN_DIR}/${object.toLowerCase()}.json: ${corrupted}`);
      return undefined;
    }
    const orgId = str(parsed.orgId);
    const records: SeedPlanRecord[] = [];
    let badIds = 0;
    for (const r of Array.isArray(parsed.records) ? (parsed.records as unknown[]) : []) {
      if (!isRecord(r)) continue;
      if (!RECORD_ID_RE.test(str(r.id) ?? '')) badIds++;
      else if (isRecord(r.values)) records.push({ id: r.id as string, values: r.values });
    }
    if (badIds > 0)
      logger.warn(`Dropped ${badIds} record(s) with an invalid id from ${SEED_PLAN_DIR}/${object.toLowerCase()}.json`);
    const deferredReferences: SeedPlanDeferredReference[] = [];
    for (const d of Array.isArray(parsed.deferredReferences) ? (parsed.deferredReferences as unknown[]) : []) {
      const field = isRecord(d) ? str(d.field) : undefined;
      const target = isRecord(d) ? str(d.target) : undefined;
      if (field && target) deferredReferences.push({ field, target });
    }
    return {
      version: typeof parsed.version === 'number' ? parsed.version : undefined,
      object,
      orgId,
      fingerprint: str(parsed.fingerprint),
      inProgress: parsed.inProgress === true ? true : undefined,
      records,
      deferredReferences
    };
  } catch (error) {
    logger.warn(`Could not read seed plan file for ${object}: ${messageOf(error)}`);
    return undefined;
  }
}
