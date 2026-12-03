import { ILogger } from '../../../../sdk/logger';
import { messageOf, scrubSecrets } from '../../../utils/utils';
import { IProjectFiles, ProjectFileStat } from '../../../../sdk/projectFiles';
import { SEED_SCHEMA_VERSION } from './seedFingerprint';
import { RECORDS_PER_OBJECT, SeedRecord } from './seedTypes';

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

/**
 * A stored plan keeps at most this many records; the rest are dropped with one warning. Bounds what a
 * hand-edited or foreign plan can make the step generate and update (ten times the usual set).
 */
export const MAX_STORED_RECORDS = RECORDS_PER_OBJECT * 10;
/** Text of a file that does not parse but still has the plan tag: a plan cut short or damaged. */
const TAG_TEXT_RE = new RegExp(`"${SEED_PLAN_TAG}"\\s*:\\s*true`);

/** A single plain folder name: not empty, `.` or `..`, no separators, NUL or `:` (drive or stream), no edge whitespace. */
export const isValidPlanDirName = (name: string): boolean =>
  name !== '' && name !== '.' && name !== '..' && !/[\\/\0:]/.test(name) && name.trim() === name;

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
 * Why a stored plan is corrupted, or undefined when it is fine: an org id that is missing or
 * invalid (a plan with no org id cannot be matched to an org, so it is never trusted). A bad
 * record id does not corrupt the plan; the reader drops just that record.
 *
 * Known limits, on purpose: ids are only format-checked, never looked up in the org (no org
 * reads), so a record deleted in the org later is not detected; a lookup to it or an update by
 * its id can fail and the row is reported as failed. A corrupted plan is deleted and replaced by
 * a fresh one; rows created earlier stay in the org (the step never deletes records), so
 * regenerating can leave duplicates.
 */
function corruptionOf(plan: Record<string, unknown>): string | undefined {
  const orgId = str(plan.orgId);
  if (orgId === undefined) return 'it has no org id';
  return ORG_ID_RE.test(orgId) ? undefined : 'its org id is not valid';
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

/**
 * Make sure `<dir>/.gitignore` has exactly `*` so seed files are never committed. Runs on
 * every write, so a folder that already exists without one gets it too. Absent: created
 * exclusively (losing a race, EEXIST, is fine). A regular file with other content (empty
 * after an interrupted create, `!*`, user edits) is rewritten: leaving it would let a stray
 * `!*` publish the plan files. A symlink or non-regular entry is never written through.
 * Returns false when it cannot be made right.
 */
export async function ensureGitignore(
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

/** What reading an existing plan target found. */
type OurFile =
  | { kind: 'plan'; content: Record<string, unknown> }
  /** Tagged but not valid JSON (cut short, damaged): treated as a corrupted plan. */
  | { kind: 'damaged' }
  /** Not ours, or not readable: left alone. `why` completes "Not <verb> <file>: ...". */
  | { kind: 'refused'; why: string };

/**
 * Classify an existing target. A leading BOM (Notepad and some editors add one) is ignored. A file
 * that is JSON with the plan tag is a plan; one that does not parse but still shows the tag is
 * damaged; anything else is not ours.
 */
async function readOurFile(projectFiles: IProjectFiles, file: string, size: number): Promise<OurFile> {
  if (size > MAX_EXISTING_BYTES) return { kind: 'refused', why: 'it is larger than the plan size limit' };
  if (!projectFiles.readFile) return { kind: 'refused', why: 'the host cannot read files' };
  let text: string;
  try {
    text = (await projectFiles.readFile(file, { maxBytes: MAX_EXISTING_BYTES })).replace(/^\uFEFF/, '');
  } catch (error) {
    return { kind: 'refused', why: `it could not be read (${scrubSecrets(messageOf(error))})` };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && parsed[SEED_PLAN_TAG] === true
      ? { kind: 'plan', content: parsed }
      : { kind: 'refused', why: 'it was not generated by the previewer' };
  } catch {
    return TAG_TEXT_RE.test(text)
      ? { kind: 'damaged' }
      : { kind: 'refused', why: 'it was not generated by the previewer' };
  }
}

interface PlanLocation {
  /** The host's plan folder name (`seedPlanDir`). */
  planDirName: string;
  dir: string;
  target: string;
  /** Stat of the target, when it exists. */
  existing?: ProjectFileStat;
  /** Parsed content of the existing tagged file (read once, here). */
  content?: Record<string, unknown>;
  /** The existing target carries the tag but is not valid JSON; it counts as corrupted. */
  damaged?: boolean;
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
  // A host without these cannot be guarded safely: skip rather than guess.
  if (!projectFiles.statPath || !projectFiles.realPath || !projectFiles.isPathInside) return undefined;
  const planDirName = projectFiles.seedPlanDir;
  if (planDirName === undefined || !isValidPlanDirName(planDirName)) {
    logger.warn(`Not ${verb} seed plan files: the host gave no valid seedPlanDir (one plain folder name)`);
    return undefined;
  }
  if (!isValidObjectApiName(object)) {
    logger.warn(`Not ${verb} a seed plan file: "${object}" is not a valid object API name`);
    return undefined;
  }
  const rootStat = await projectFiles.statPath(projectRoot);
  if (!rootStat?.isDirectory && !rootStat?.isSymbolicLink) {
    logger.warn(`Not ${verb} a seed plan file: the project root does not exist`);
    return undefined;
  }
  const realRoot = await projectFiles.realPath(projectRoot);
  // A root that is a symlink to a file passes the check above; the real path must be a folder.
  if (!(await projectFiles.statPath(realRoot))?.isDirectory) {
    logger.warn(`Not ${verb} a seed plan file: the project root is not a folder`);
    return undefined;
  }
  const dir = joinPath(realRoot, planDirName);

  const dirStat = await projectFiles.statPath(dir);
  if (dirStat?.isSymbolicLink || (dirStat && !dirStat.isDirectory)) {
    logger.warn(`Not ${verb} seed plan files: ${planDirName} is not a plain folder`);
    return undefined;
  }
  // The host decides path equality (it knows the file system's case rule): inside both ways means same path.
  if (dirStat) {
    const realDir = await projectFiles.realPath(dir);
    if (!(projectFiles.isPathInside(dir, realDir) && projectFiles.isPathInside(realDir, dir))) {
      logger.warn(`Not ${verb} seed plan files: ${planDirName} resolves outside the project`);
      return undefined;
    }
  }

  // The name check above keeps `<object>.json` a single plain segment directly inside `dir`.
  // Lower-cased, so `Account` and `account` are one file on case-insensitive file systems.
  const fileName = `${object.toLowerCase()}.json`;
  const target = joinPath(dir, fileName);

  const existing: ProjectFileStat | undefined = dirStat ? await projectFiles.statPath(target) : undefined;
  let content: Record<string, unknown> | undefined;
  let damaged = false;
  if (existing) {
    if (existing.isSymbolicLink || !existing.isFile) {
      logger.warn(`Not ${verb} ${planDirName}/${fileName}: it is not a regular file`);
      return undefined;
    }
    const ours = await readOurFile(projectFiles, target, existing.size);
    if (ours.kind === 'refused') {
      logger.warn(`Not ${verb} ${planDirName}/${fileName}: ${ours.why}`);
      return undefined;
    }
    if (ours.kind === 'plan') content = ours.content;
    else damaged = true;
  }
  return { planDirName, dir, target, existing, content, damaged };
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
 * - the host must provide `isPathInside` (it owns the case rule); without it nothing is written;
 * - the resolved target must sit directly inside `<projectRoot>/.seed-plan/`;
 * - `.seed-plan` and the target are never symlinks (checked with lstat), and the
 *   real path of `.seed-plan` must stay under the real project root;
 * - an existing target is updated only if it parses as JSON and has the tag;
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
  plan: SeedPlanInput,
  logger: ILogger
): Promise<boolean> {
  // One write at a time per project: the checks and the host write of one plan never overlap another's.
  // Keyed by the root with one separator and no trailing one, so `C:\p`, `C:/p` and `C:/p/` share a queue.
  const key = projectRoot.replace(/[\\/]+/g, '/').replace(/\/$/, '');
  const previous = writeQueues.get(key) ?? Promise.resolve();
  const run = previous.then(() => writeOne(projectFiles, projectRoot, plan, logger));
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
  plan: SeedPlanInput,
  logger: ILogger
): Promise<boolean> {
  try {
    if (!projectFiles.writeFile || (plan.records.length === 0 && !plan.inProgress)) return false;
    const location = await locatePlan(projectFiles, projectRoot, plan.object, logger, 'writing');
    if (!location) return false;
    if (!(await ensureGitignore(projectFiles, location.dir, location.planDirName, logger))) return false;

    const deferred = plan.deferredReferences ?? [];
    // A corrupted file is replaced from scratch: nothing of it (not even unknown keys) is carried over.
    // It is deleted first, so if the write below fails or hangs no stale plan is left behind. A host
    // without `deleteFile` falls back to the full overwrite of the next successful write.
    // `location.target` already passed the plan guards, so this only ever deletes a plan file.
    const corrupted = location.damaged
      ? 'it is not valid JSON'
      : location.content
        ? corruptionOf(location.content)
        : undefined;
    if (corrupted) {
      logger.warn(`Replacing corrupted plan ${location.planDirName}/${plan.object.toLowerCase()}.json: ${corrupted}`);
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
    await projectFiles.writeFile(location.target, `${JSON.stringify(body, null, 2)}\n`);
    return true;
  } catch (error) {
    logger.warn(`Could not write seed plan file for ${plan.object}: ${scrubSecrets(messageOf(error))}`);
    return false;
  }
}

/**
 * Delete the plan files of objects the project no longer uses. `used` is every object name the project
 * scan found (any case); a plan file whose object is not in it is stale. Best effort and never throws.
 * Needs `listFiles`, `deleteFile` and the plan guards; each candidate goes through `locatePlan`, so only a
 * regular, tagged plan file directly inside the plan folder is ever deleted. The rows stay in the org.
 * Returns the number of files deleted.
 */
export async function removeStaleSeedPlans(
  projectFiles: IProjectFiles,
  projectRoot: string,
  used: Iterable<string>,
  logger: ILogger
): Promise<number> {
  try {
    const planDirName = projectFiles.seedPlanDir;
    if (!projectFiles.listFiles || !projectFiles.deleteFile) return 0;
    if (planDirName === undefined || !isValidPlanDirName(planDirName)) return 0;
    const keep = new Set([...used].map(name => name.toLowerCase()));
    const prefix = `${slashed(joinPath(projectRoot, planDirName))}/`;
    let removed = 0;
    for (const file of await projectFiles.listFiles([joinPath(projectRoot, planDirName)])) {
      const rest = slashed(file).startsWith(prefix) ? slashed(file).slice(prefix.length) : undefined;
      if (!rest || rest.includes('/') || !rest.endsWith('.json')) continue;
      const object = rest.slice(0, -'.json'.length);
      if (!isValidObjectApiName(object) || keep.has(object.toLowerCase())) continue;
      const location = await locatePlan(projectFiles, projectRoot, object, logger, 'removing');
      // Only an existing plan of ours: a missing file, a damaged one or a foreign one stays as it is.
      if (!location?.existing || !location.content) continue;
      await projectFiles.deleteFile(location.target);
      removed++;
      logger.info(`Removed the seed plan for ${object}: the project no longer uses it`);
    }
    return removed;
  } catch (error) {
    logger.warn(`Could not remove stale seed plan files: ${scrubSecrets(messageOf(error))}`);
    return 0;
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

/** What the reader can check a stored plan against. Each part is optional; what is given is enforced. */
export interface SeedPlanReadChecks {
  /** The object's record id prefix (three characters). Records with another prefix are dropped. */
  keyPrefix?: string;
  /** The object's field API names (any case). Keys of a record's `values` outside this set are dropped. */
  fieldNames?: Iterable<string>;
}

/**
 * Read `<projectRoot>/.seed-plan/<Object>.json` with the same guards as the
 * writer (name, containment, symlinks, size cap, tag). Undefined when there is no
 * usable plan: missing, refused, unreadable, or corrupted (invalid JSON with the tag, or a
 * missing or invalid org id; one warning). A plan is data from disk, so it is trusted only as far as it
 * is checked: a record without a valid 15 or 18 character id (or, with `checks.keyPrefix`, with
 * another prefix), a non-object record and a record without an object `values` are dropped;
 * `values` keys outside `checks.fieldNames` are dropped; at most `MAX_STORED_RECORDS` records
 * are kept. Each kind of drop gives one warning with the count. Whether the plan belongs to the
 * current org is the caller's decision (it gets `orgId`). Never throws.
 */
export async function readSeedPlanFile(
  projectFiles: IProjectFiles,
  projectRoot: string,
  object: string,
  logger: ILogger,
  checks: SeedPlanReadChecks = {}
): Promise<StoredSeedPlan | undefined> {
  try {
    if (!projectFiles.readFile) return undefined;
    const location = await locatePlan(projectFiles, projectRoot, object, logger, 'reading');
    if (!location?.existing) return undefined;
    const parsed = location.content;
    const fileLabel = `${location.planDirName}/${object.toLowerCase()}.json`;
    const corrupted = location.damaged ? 'it is not valid JSON' : parsed ? corruptionOf(parsed) : undefined;
    if (corrupted) {
      logger.warn(`Ignoring corrupted plan ${fileLabel}: ${corrupted}`);
      return undefined;
    }
    if (!parsed) return undefined;
    const orgId = str(parsed.orgId);
    const allowedFields = checks.fieldNames ? new Set([...checks.fieldNames].map(f => f.toLowerCase())) : undefined;
    const records: SeedPlanRecord[] = [];
    let badIds = 0;
    let wrongPrefix = 0;
    let droppedKeys = 0;
    let overCap = 0;
    for (const r of Array.isArray(parsed.records) ? (parsed.records as unknown[]) : []) {
      if (!isRecord(r)) continue;
      const id = str(r.id) ?? '';
      if (!RECORD_ID_RE.test(id)) badIds++;
      else if (checks.keyPrefix && !id.startsWith(checks.keyPrefix)) wrongPrefix++;
      else if (isRecord(r.values)) {
        if (records.length >= MAX_STORED_RECORDS) {
          overCap++;
          continue;
        }
        const values = allowedFields
          ? Object.fromEntries(
              Object.entries(r.values).filter(([key]) => {
                const keep = allowedFields.has(key.toLowerCase());
                if (!keep) droppedKeys++;
                return keep;
              })
            )
          : r.values;
        records.push({ id, values });
      }
    }
    if (badIds > 0) logger.warn(`Dropped ${badIds} record(s) with an invalid id from ${fileLabel}`);
    if (wrongPrefix > 0)
      logger.warn(`Dropped ${wrongPrefix} record(s) from ${fileLabel}: the id is not a ${object} id (prefix)`);
    if (droppedKeys > 0) logger.warn(`Dropped ${droppedKeys} value(s) from ${fileLabel}: not a field of ${object}`);
    if (overCap > 0)
      logger.warn(`Dropped ${overCap} record(s) from ${fileLabel}: more than ${MAX_STORED_RECORDS} are never kept`);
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
    logger.warn(`Could not read seed plan file for ${object}: ${scrubSecrets(messageOf(error))}`);
    return undefined;
  }
}
