import { ComponentSet, SourceComponent, VirtualTreeContainer } from '@salesforce/source-deploy-retrieve';
import { ILogger } from '../../../../sdk/logger';
import { IProjectFiles } from '../../../../sdk/projectFiles';
import { isApiName } from './seedNames';
import { EXTRACTORS, LocalFieldDef, Need, ReadText, Use, XmlNode } from './seedUsageExtractors';

/**
 * Setup and system objects that are never worth seeding, even when the project
 * touches them (a layout on User, a lookup to Group, ...).
 */
export const BLOCKED_STANDARD_OBJECTS = new Set([
  // Email and notification senders: inserting these sends mail or notifies people.
  'announcement',
  'brandtemplate',
  'collaborationgroup',
  'collaborationgroupmember',
  'collaborationinvitation',
  'emailmessage',
  'emailservicesaddress',
  'emailservicesfunction',
  'emailtemplate',
  'entitysubscription',
  'feedcomment',
  'feeditem',
  'letterhead',
  'networkmember',
  'orgwideemailaddress',
  'topic',
  'topicassignment',
  // Code and metadata: inserting these deploys code or changes the org's setup.
  'apexclass',
  'apexcomponent',
  'apexpage',
  'apextestsuite',
  'apextrigger',
  'auradefinitionbundle',
  'customfield',
  'customobject',
  'customtab',
  'externalstring',
  'flowdefinitionview',
  'lightningcomponentbundle',
  'scontrol',
  // Access and security: inserting these changes who can see or do what.
  'fieldpermissions',
  'group',
  'groupmember',
  'groupshare',
  'objectpermissions',
  'organization',
  'packagelicense',
  'permissionset',
  'permissionsetassignment',
  'permissionsetgroup',
  'permissionsetgroupcomponent',
  'permissionsetlicense',
  'permissionsetlicenseassign',
  'profile',
  'queue',
  'queuesobject',
  'setupentityaccess',
  'user',
  'userlicense',
  'userpackagelicense',
  'userrole',
  'usershare',
  // Territories, communities and sites.
  'domain',
  'network',
  'site',
  'territory',
  'territory2',
  'territory2model',
  'territory2rule',
  'territory2type',
  'userterritory2association',
  // Files, folders and content libraries.
  'attachment',
  'contentasset',
  'contentbody',
  'contentdistribution',
  'contentdocument',
  'contentdocumentlink',
  'contentfolder',
  'contentfolderitem',
  'contentfolderlink',
  'contentnote',
  'contentversion',
  'contentworkspace',
  'contentworkspacedoc',
  'document',
  'folder',
  'staticresource',
  // System-managed: jobs, logs, approvals and other records the platform owns.
  'apexlog',
  'asyncapexjob',
  'authsession',
  'businesshours',
  'connectedapplication',
  'cronjobdetail',
  'crontrigger',
  'eventlogfile',
  'loginhistory',
  'loginip',
  'namedcredential',
  'processdefinition',
  'processinstance',
  'processinstancestep',
  'processinstanceworkitem',
  'recordtype',
  'setupaudittrail'
]);

/** Objects and fields the project uses, read from its source. All names are lowercased (API names are case-insensitive). */
export interface ProjectUsage {
  /** Custom objects (`__c`) the project defines or references. */
  customObjects: string[];
  /** Standard objects the project references (minus the non-seedable blocklist). */
  standardObjects: string[];
  /** Objects with a CustomObject definition in the project source (custom or standard customizations). */
  definedObjects: string[];
  /** Per object, field API names the project references, lowercased. */
  fieldsInUse: Map<string, Set<string>>;
  /** Per object, typed custom field definitions from project source, keyed by lowercased field name. */
  localFields: Map<string, Map<string, LocalFieldDef>>;
}

/** How the seeder treats an sObject API name. */
export type SeedObjectKind = 'custom' | 'standard' | 'excluded';

/**
 * Classify an sObject API name by name alone.
 * - `custom`: ends with `__c`, namespaced or not (`Car__c`, `ns__Car__c`).
 * - `standard`: no `__` anywhere in the name and not on the setup/system
 *   blocklist. The `__` rule rules out `__mdt`, `__e`, `__x`, `__b`, `__kav` and
 *   the `__Share`, `__History`, `__Feed`, `__ChangeEvent` companions.
 * - `excluded`: everything else; never seeded.
 */
export function seedObjectKind(name: string): SeedObjectKind {
  const lower = name.toLowerCase();
  if (lower.endsWith('__c')) return 'custom';
  if (!lower.includes('__') && !BLOCKED_STANDARD_OBJECTS.has(lower)) return 'standard';
  return 'excluded';
}

/** The component and its children. A component with malformed children still counts on its own. */
const walk = (c: SourceComponent): SourceComponent[] => {
  try {
    return [c, ...c.getChildren().flatMap(walk)];
  } catch {
    return [c];
  }
};

/** Code files worth loading from inside an LWC/Aura bundle. */
const BUNDLE_FILE_RE = /\.(js|ts|html|cmp|app|design)$/;

/** Max concurrent file reads in one scan. */
export const MAX_CONCURRENT_READS = 16;
/** Files larger than this (xml, content, bundle code) are skipped; generated or minified blobs are not worth parsing. */
export const MAX_FILE_BYTES = 1024 * 1024;

/** Run async tasks with at most `limit` in flight. */
function createLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/** Most files and components one scan looks at; past this the rest are skipped with a warning. */
export const MAX_SCAN_FILES = 50_000;

/**
 * Cache that only keeps keys marked shared (a path used by more than one
 * component, like a CustomObject file holding its fields). Everything else is
 * parsed, used and dropped, so a big project does not stay in memory.
 */
class SharedCache<V> extends Map<string, V> {
  constructor(private readonly shared: ReadonlySet<string>) {
    super();
  }
  override set(key: string, value: V): this {
    return this.shared.has(key) ? super.set(key, value) : this;
  }
}

/** Scan-wide file reader: bounded concurrency, size cap, shared paths cached (see `release`). Never rejects. */
function createReader(
  projectFiles: IProjectFiles,
  shared: ReadonlySet<string>,
  logger?: ILogger,
  signal?: AbortSignal
): { read: (path: string) => Promise<string>; release: (path: string) => void } {
  const cache = new Map<string, Promise<string>>();
  const limit = createLimiter(MAX_CONCURRENT_READS);
  const load = (path: string): Promise<string> =>
    limit(async () => {
      if (signal?.aborted) return '';
      try {
        const stat = await projectFiles.statPath?.(path);
        if (stat && stat.size > MAX_FILE_BYTES) {
          logger?.warn(`Skipping ${path} for seed usage: ${stat.size} bytes exceeds ${MAX_FILE_BYTES}`);
          return '';
        }
        return await projectFiles.readFile!(path);
      } catch {
        // missing, unreadable or a folder: treated as no text
        return '';
      }
    });
  return {
    read: path => {
      if (!shared.has(path)) return load(path);
      let pending = cache.get(path);
      if (!pending) {
        pending = load(path);
        cache.set(path, pending);
      }
      return pending;
    },
    release: path => void cache.delete(path)
  };
}

/** Paths a component's extractor needs, per its declared `needs`. */
function pathsFor(c: SourceComponent, needs: Need | Need[]): string[] {
  const set = new Set(Array.isArray(needs) ? needs : [needs]);
  const paths: Array<string | undefined> = [];
  if (set.has('xml')) paths.push(c.xml);
  if (set.has('content')) paths.push(c.content);
  if (set.has('bundle')) {
    try {
      paths.push(...c.walkContent().filter(p => BUNDLE_FILE_RE.test(p)));
    } catch {
      // no bundle content
    }
  }
  return [...new Set(paths.filter((p): p is string => !!p))];
}

/**
 * Enumerate source components. With a host `listFiles`, SDR reads the tree we
 * give it (so virtual or non-Node file systems work); otherwise SDR uses node
 * fs. Either way SDR still reads `.forceignore` through node fs.
 */
function enumerate(fsPaths: string[], files: string[] | undefined): SourceComponent[] {
  const set = files
    ? ComponentSet.fromSource({ fsPaths, tree: VirtualTreeContainer.fromFilePaths(files) })
    : ComponentSet.fromSource(fsPaths);
  return set.getSourceComponents().toArray().flatMap(walk);
}

const emptyUsage = (): ProjectUsage => ({
  customObjects: [],
  standardObjects: [],
  definedObjects: [],
  fieldsInUse: new Map(),
  localFields: new Map()
});

/**
 * Find what the project uses, from source only. The scan itself makes no org
 * calls; describe (and the minimal required-parent pull) happens later. A
 * table of extractors (`EXTRACTORS`, one per metadata type) reads each component:
 * object folders and their children, layouts, pages, flows, Apex, LWC/Aura,
 * automation rules, security, reports, apps and more. Add a type by adding a
 * row there.
 *
 * Declarative metadata and code heuristics both feed the same sets. Dynamic or
 * unparseable references are ignored; required fields are always added later
 * from describe, so objects found this way still insert. Object and field names are
 * lowercased everywhere (API names are case-insensitive).
 * Malformed XML files are logged to `logger` and skipped.
 *
 * Each component is read, extracted and dropped in turn (only paths shared by
 * several components stay cached until their last user is done). What an
 * extractor finds is recorded per component and applied in component order, so
 * the result does not depend on read timing. At most {@link MAX_SCAN_FILES}
 * files and components are looked at. When `signal` aborts, the scan stops and
 * returns what it has.
 */
export async function scanProjectUsage(
  fsPaths: string[],
  projectFiles: IProjectFiles,
  logger?: ILogger,
  signal?: AbortSignal
): Promise<ProjectUsage> {
  const names = new Set<string>();
  const defined = new Set<string>();
  const fields = new Map<string, Set<string>>();
  const localFields = new Map<string, Map<string, LocalFieldDef>>();
  const addObject = (name: string): string | undefined => {
    if (!isApiName(name)) return undefined;
    const key = name.toLowerCase();
    names.add(key);
    return key;
  };
  const addField = (object: string, field: string): void => {
    const key = addObject(object);
    if (!key || !isApiName(field)) return;
    if (!fields.has(key)) fields.set(key, new Set());
    fields.get(key)!.add(field.toLowerCase());
  };
  const localField = (object: string, field: string, def: LocalFieldDef): void => {
    const key = addObject(object);
    if (!key || !isApiName(field)) return;
    if (!localFields.has(key)) localFields.set(key, new Map());
    localFields.get(key)!.set(field.toLowerCase(), def);
  };
  // Security metadata (Profile, PermissionSet) is the weakest signal: collected here, merged at the end.
  const securityFields = new Map<string, Set<string>>();
  const securityUse: Use = {
    object: n => {
      if (isApiName(n) && !securityFields.has(n.toLowerCase())) securityFields.set(n.toLowerCase(), new Set());
    },
    field: (o, f) => {
      if (!isApiName(o) || !isApiName(f)) return;
      const key = o.toLowerCase();
      if (!securityFields.has(key)) securityFields.set(key, new Set());
      securityFields.get(key)!.add(f.toLowerCase());
    }
  };
  const use: Use = { object: n => void addObject(n), field: (o, f) => addField(o, f) };

  let components: SourceComponent[] = [];
  if (signal?.aborted) return emptyUsage();
  try {
    let files: string[] | undefined;
    if (projectFiles.listFiles) {
      try {
        files = await projectFiles.listFiles(fsPaths);
      } catch (error) {
        logger?.warn(`Could not list project files; falling back to the default scan: ${String(error)}`);
      }
    }
    if (files && files.length > MAX_SCAN_FILES) {
      logger?.warn(
        `Project has ${files.length} files; scanning only the first ${MAX_SCAN_FILES} (sorted) for seed usage`
      );
      files = [...files].sort().slice(0, MAX_SCAN_FILES);
    }
    components = enumerate(fsPaths, files);
    if (components.length > MAX_SCAN_FILES) {
      logger?.warn(
        `Project has ${components.length} components; scanning only the first ${MAX_SCAN_FILES} for seed usage`
      );
      components = components.slice(0, MAX_SCAN_FILES);
    }
  } catch (error) {
    logger?.warn(`Could not scan project source for seed usage: ${String(error)}`);
  }

  // Which paths more than one component needs: only those stay cached (a CustomObject file shared with its fields).
  const wanted = components.map(c => {
    const extractor = EXTRACTORS[c.type.name];
    return extractor && extractor.needs !== 'none' && projectFiles.readFile ? pathsFor(c, extractor.needs) : [];
  });
  const refs = new Map<string, number>();
  for (const paths of wanted) for (const p of paths) refs.set(p, (refs.get(p) ?? 0) + 1);
  const shared = new Set([...refs].filter(([, n]) => n > 1).map(([p]) => p));
  const { read: readPath, release } = createReader(projectFiles, shared, logger, signal);
  const xmlCache = new SharedCache<XmlNode | undefined>(shared);

  // Per component: read, extract into a list of recorded changes, drop the text. Applied in component order below.
  const recorded: Array<Array<() => void>> = components.map(() => []);
  await Promise.all(
    components.map(async (component, i) => {
      if (signal?.aborted) return;
      const extractor = EXTRACTORS[component.type.name];
      const paths = wanted[i];
      let texts = new Map<string, string>();
      try {
        if (!extractor || extractor.needs === 'none') return;
        await Promise.all(paths.map(async p => texts.set(p, await readPath(p))));
        if (signal?.aborted) return;
        const events = recorded[i];
        const record = (target: Use): Use => ({
          object: n => void events.push(() => target.object(n)),
          field: (o, f) => void events.push(() => target.field(o, f))
        });
        const read: ReadText = p => (p ? (texts.get(p) ?? '') : '');
        try {
          extractor({
            component,
            fullName: component.fullName,
            metadata: record(use),
            code: record(use),
            security: record(securityUse),
            localField: (o, f, def) => void events.push(() => localField(o, f, def)),
            read,
            logger,
            xmlCache
          });
        } catch {
          // One unreadable or odd component must not stop the scan.
        }
      } finally {
        texts = new Map();
        for (const p of paths) {
          if (!shared.has(p)) continue;
          const left = (refs.get(p) ?? 1) - 1;
          refs.set(p, left);
          if (left <= 0) {
            release(p);
            xmlCache.delete(p);
          }
        }
      }
    })
  );
  components.forEach((component, i) => {
    if (component.type.name === 'CustomObject') {
      const key = addObject(component.fullName);
      if (key) defined.add(key);
    }
    for (const apply of recorded[i]) apply();
    recorded[i] = [];
  });

  // Apply security fields once, now that every other component is processed. Never adds objects.
  let ignored = 0;
  for (const [object, secFields] of securityFields) {
    if (!names.has(object) || (seedObjectKind(object) === 'excluded' && !defined.has(object))) {
      ignored++;
      continue;
    }
    if (!secFields.size) continue;
    if (!fields.has(object)) fields.set(object, new Set());
    for (const f of secFields) fields.get(object)!.add(f);
  }
  if (ignored) logger?.debug?.(`Ignored ${ignored} object(s) named only by security metadata for seed usage`);

  const sorted = [...names].sort();
  return {
    customObjects: sorted.filter(n => seedObjectKind(n) === 'custom'),
    standardObjects: sorted.filter(n => seedObjectKind(n) === 'standard'),
    definedObjects: sorted.filter(n => defined.has(n)),
    fieldsInUse: fields,
    localFields
  };
}
