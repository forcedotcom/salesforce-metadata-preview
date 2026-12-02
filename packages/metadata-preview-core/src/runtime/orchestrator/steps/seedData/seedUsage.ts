import * as nodePath from 'node:path';
import { ComponentSet, SourceComponent, VirtualTreeContainer } from '@salesforce/source-deploy-retrieve';
import { ILogger } from '../../../../sdk/logger';
import { IProjectFiles } from '../../../../sdk/projectFiles';
import { isApiName } from './seedNames';
import {
  EXTRACTORS,
  LocalValidationRule,
  Need,
  ReadText,
  Use,
  XmlNode,
  flowLabels,
  flowStartObject,
  normalizeFlowLabel,
  triggerObject
} from './seedUsageExtractors';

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

/**
 * Standard objects that cannot be seeded from generated data alone (a required parent record
 * that seeding never creates). Never queued or pulled in as parents. Value is the reason.
 */
export const UNSEEDABLE_STANDARD_OBJECTS: ReadonlyMap<string, string> = new Map([
  ['pricebookentry', 'needs a standard price'],
  ['opportunitylineitem', 'needs a PricebookEntry'],
  ['orderitem', 'needs a PricebookEntry'],
  ['quotelineitem', 'needs a PricebookEntry'],
  ['campaignmember', 'needs a Lead or Contact']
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
  /**
   * How many times the project's source (metadata and code, not Profile/PermissionSet) names each
   * object. Keys are lowercased API names, the same keys as `customObjects` / `standardObjects`.
   * There is no local-source schema fallback: seeding runs after deploy, so describe is the truth,
   * and when describe fails the writes fail too.
   */
  objectUseCounts: ReadonlyMap<string, number>;
  /** Objects the project uses that cannot be seeded, with the reason. Lowercased names, sorted. */
  unseedable?: Array<{ name: string; reason: string }>;
  /** Per object, the validation rules found in local `.validationRule-meta.xml` files. */
  validationRules: Map<string, LocalValidationRule[]>;
  /**
   * Customer code found in source, by lowercased component name (trigger, Apex class
   * or flow API name): the objects it runs on. Trigger: its object. Flow: its start
   * object. Class: the objects its source references.
   */
  components: Map<string, Set<string>>;
  /** Which of `components` are triggers or flows (lowercased name -> kind). Classes are left out. */
  componentKinds?: Map<string, 'trigger' | 'flow'>;
  /** Flow labels (the text error messages carry): normalized label -> lowercased flow API names. */
  flowLabels: Map<string, Set<string>>;
}

/** How the seeder treats an sObject API name. */
export type SeedObjectKind = 'custom' | 'standard' | 'excluded';

/** True for a custom API name (`__c` suffix), whatever the casing. Salesforce names are case-insensitive. */
export function isCustomName(name: string): boolean {
  return name.toLowerCase().endsWith('__c');
}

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
  if (isCustomName(lower)) return 'custom';
  if (!lower.includes('__') && !BLOCKED_STANDARD_OBJECTS.has(lower) && !UNSEEDABLE_STANDARD_OBJECTS.has(lower))
    return 'standard';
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
/** Components in flight per wave; the abort signal is checked between waves. */
const SCAN_WAVE = 64;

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
  roots: readonly string[],
  shared: ReadonlySet<string>,
  logger?: ILogger,
  signal?: AbortSignal
): { read: (path: string) => Promise<string>; release: (path: string) => void } {
  const cache = new Map<string, Promise<string>>();
  let warnedNoGuards = false;
  const limit = createLimiter(MAX_CONCURRENT_READS);
  // The real path of every file must stay inside a scanned source root (so a symlinked directory
  // cannot lead out either). Roots are compared as given and by real path (a root may itself sit
  // behind a link, e.g. /tmp -> /private/tmp). Resolved once.
  let allowedRoots: Promise<string[]> | undefined;
  const resolveRoots = (): Promise<string[]> =>
    (allowedRoots ??= Promise.all(
      roots.map(async root => {
        try {
          return (await projectFiles.realPath?.(root)) ?? root;
        } catch {
          return root;
        }
      })
    ).then(real => [...roots, ...real]));
  const load = (path: string): Promise<string> =>
    limit(async () => {
      if (signal?.aborted) return '';
      // Fail closed: the size and containment guards need statPath, realPath and isPathInside. A host
      // without them gets no file reads (metadata-declared objects are still found).
      const isInside = projectFiles.isPathInside?.bind(projectFiles);
      if (!projectFiles.statPath || !projectFiles.realPath || !isInside) {
        if (!warnedNoGuards) {
          warnedNoGuards = true;
          logger?.warn(
            'Skipping file reads for seed usage: the host has no statPath/realPath/isPathInside to guard them'
          );
        }
        return '';
      }
      try {
        // Real path of the whole path, not just the last component: a linked parent directory counts too.
        const target = await projectFiles.realPath(path);
        if (!target) return '';
        // Host-decided containment. A file that resolves outside every source root is not read.
        if (!(await resolveRoots()).some(root => isInside(root, target))) {
          logger?.debug(`Skipping ${path} for seed usage: it resolves to ${target}, outside the source roots`);
          return '';
        }
        // Size the real file: a link to a huge file must not look tiny.
        const stat = await projectFiles.statPath(target);
        if (!stat) return '';
        if (stat.size > MAX_FILE_BYTES) {
          logger?.warn(`Skipping ${path} for seed usage: ${stat.size} bytes exceeds ${MAX_FILE_BYTES}`);
          return '';
        }
        return await projectFiles.readFile!(target);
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

// Types where SDR needs a content file next to the -meta.xml (else ExpectedSourceFilesError).
const CONTENT_META = /\.(cls|trigger|page|component)-meta\.xml$/;
const RESOURCE_META = /\.resource-meta\.xml$/;

/**
 * Drop `-meta.xml` files of the common content types whose content file was filtered out (e.g. an
 * escaping symlink). SDR throws on those. This is only a cheap pre-filter: any other orphan is
 * handled by the per-directory retry in `enumerate`, so this list does not need to grow.
 */
function dropOrphanMeta(files: string[], logger?: ILogger): string[] {
  const set = new Set(files);
  // Static resource content has any extension or is a folder: collect each file's stem
  // (`dir/X` for `dir/X.ext`) and every ancestor directory once, instead of scanning all files per resource.
  const stems = new Set<string>();
  for (const f of files) {
    if (RESOURCE_META.test(f)) continue;
    const dir = nodePath.dirname(f);
    const base = nodePath.basename(f);
    const dot = base.indexOf('.');
    stems.add(nodePath.join(dir, dot > 0 ? base.slice(0, dot) : base));
    for (let d = dir; nodePath.dirname(d) !== d; d = nodePath.dirname(d)) stems.add(d);
  }
  const kept = files.filter(f => {
    const base = f.slice(0, -'-meta.xml'.length);
    if (CONTENT_META.test(f)) return set.has(base);
    if (RESOURCE_META.test(f)) return stems.has(nodePath.normalize(base.replace(/\.resource$/, '')));
    return true;
  });
  if (kept.length !== files.length)
    logger?.debug(`Skipping ${files.length - kept.length} -meta.xml file(s) with no content file`);
  return kept;
}

const fromTree = (fsPaths: string[], files: string[]): SourceComponent[] =>
  ComponentSet.fromSource({ fsPaths, tree: VirtualTreeContainer.fromFilePaths(files) })
    .getSourceComponents()
    .toArray()
    .flatMap(walk);

/**
 * Resolve one directory's files. When SDR throws (an orphan meta file of some type we do not
 * list), split by sub-directory and retry each, so one bad file only costs its own directory
 * (a warning names it). Files sitting directly in this directory are retried as a group.
 * `knownError` skips the first attempt when the caller already saw it fail.
 */
function resolveDir(dir: string, files: string[], logger?: ILogger, knownError?: unknown): SourceComponent[] {
  let error = knownError;
  if (error === undefined) {
    try {
      return fromTree([dir], files);
    } catch (e) {
      error = e;
    }
  }
  const children = new Map<string, string[]>();
  const direct: string[] = [];
  for (const f of files) {
    const [first, ...rest] = nodePath.relative(dir, f).split(/[\\/]/);
    if (rest.length === 0) direct.push(f);
    else children.set(first, [...(children.get(first) ?? []), f]);
  }
  if (children.size === 0) {
    logger?.warn(`Skipping ${dir} for seed usage: could not resolve its source (${String(error)})`);
    return [];
  }
  const found = [...children].flatMap(([name, group]) => resolveDir(nodePath.join(dir, name), group, logger));
  if (direct.length > 0) {
    try {
      found.push(...fromTree(direct, direct));
    } catch (e) {
      logger?.warn(`Skipping ${direct.length} file(s) directly in ${dir} for seed usage: ${String(e)}`);
    }
  }
  return found;
}

/**
 * Enumerate source components. With a host `listFiles`, SDR reads the tree we
 * give it (so virtual or non-Node file systems work); otherwise SDR uses node
 * fs. Either way SDR still reads `.forceignore` through node fs.
 *
 * The virtual tree (`VirtualTreeContainer.fromFilePaths`) reads every file's contents as
 * empty, so SDR cannot resolve the children of non-decomposed types (Workflow,
 * SharingRules, CustomLabels, ...). That is safe here: the extractors read the parent
 * file through `projectFiles.readFile`, not through the tree.
 */
function enumerate(
  fsPaths: string[],
  allFiles: string[] | undefined,
  isPathInside: (root: string, file: string) => boolean,
  logger?: ILogger
): SourceComponent[] {
  if (allFiles) {
    const files = dropOrphanMeta(allFiles, logger);
    // VirtualTreeContainer only creates directories that contain a listed file, and
    // fromSource throws on a root it does not know. An empty root (or one emptied by
    // MAX_SCAN_FILES) must not lose the whole scan, so pass only roots with files.
    const withFiles = fsPaths.filter(root => files.some(f => isPathInside(root, f)));
    const dropped = fsPaths.filter(root => !withFiles.includes(root));
    if (dropped.length > 0) logger?.debug(`Skipping source roots with no listed files: ${dropped.join(', ')}`);
    if (withFiles.length === 0) return [];
    try {
      return fromTree(withFiles, files);
    } catch (error) {
      logger?.debug(`Source resolution failed (${String(error)}); retrying per source root and directory`);
      return withFiles.flatMap(root =>
        resolveDir(
          root,
          files.filter(f => isPathInside(root, f)),
          logger,
          withFiles.length === 1 ? error : undefined
        )
      );
    }
  }
  try {
    return ComponentSet.fromSource(fsPaths).getSourceComponents().toArray().flatMap(walk);
  } catch (error) {
    // Without a host file list there is no tree to split; retry per source root so one bad root costs only itself.
    if (fsPaths.length < 2) throw error;
    return fsPaths.flatMap(root => {
      try {
        return ComponentSet.fromSource([root]).getSourceComponents().toArray().flatMap(walk);
      } catch (e) {
        logger?.warn(`Skipping ${root} for seed usage: could not resolve its source (${String(e)})`);
        return [];
      }
    });
  }
}

const emptyUsage = (): ProjectUsage => ({
  customObjects: [],
  standardObjects: [],
  definedObjects: [],
  fieldsInUse: new Map(),
  objectUseCounts: new Map(),
  validationRules: new Map(),
  flowLabels: new Map(),
  components: new Map()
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
  const useCounts = new Map<string, number>();
  const addObject = (name: string): string | undefined => {
    if (!isApiName(name)) return undefined;
    const key = name.toLowerCase();
    names.add(key);
    useCounts.set(key, (useCounts.get(key) ?? 0) + 1);
    return key;
  };
  const addField = (object: string, field: string): void => {
    const key = addObject(object);
    if (!key || !isApiName(field)) return;
    if (!fields.has(key)) fields.set(key, new Set());
    fields.get(key)!.add(field.toLowerCase());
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
  const rules = new Map<string, LocalValidationRule[]>();
  const componentObjects = new Map<string, Set<string>>();
  const runsOn = (component: string, object: string | undefined): void => {
    if (!object || !isApiName(object)) return;
    const key = component.toLowerCase();
    componentObjects.set(key, (componentObjects.get(key) ?? new Set()).add(object.toLowerCase()));
  };
  const componentKinds = new Map<string, 'trigger' | 'flow'>();
  const labelIndex = new Map<string, Set<string>>();
  const use: Use = {
    object: n => void addObject(n),
    field: (o, f) => addField(o, f),
    validationRule: (o, rule) => {
      const key = addObject(o);
      if (!key) return;
      rules.set(key, [...(rules.get(key) ?? []), rule]);
    }
  };

  let components: SourceComponent[] = [];
  if (signal?.aborted) return emptyUsage();
  try {
    let files: string[] | undefined;
    // Grouping listed files by root needs the host's containment rule; without it use SDR's node-fs scan.
    if (projectFiles.listFiles && projectFiles.isPathInside) {
      try {
        // One past the cap, so a tree that exceeds it is still detected (and warned about) below.
        files = await projectFiles.listFiles(fsPaths, MAX_SCAN_FILES + 1);
      } catch (error) {
        logger?.warn(`Could not list project files; falling back to the default scan: ${String(error)}`);
      }
    }
    if (files && files.length > MAX_SCAN_FILES) {
      logger?.warn(
        `Project has more than ${MAX_SCAN_FILES} files; scanning only ${MAX_SCAN_FILES} for seed usage (object folders first, then by path)`
      );
      // Objects and their fields matter most, so they go first; the rest is cut in path order.
      const isObjectFile = (f: string): boolean => nodePath.normalize(f).split(nodePath.sep).includes('objects');
      files = files
        .map(f => ({ f, rank: isObjectFile(f) ? 0 : 1 }))
        .sort((a, b) => a.rank - b.rank || (a.f < b.f ? -1 : a.f > b.f ? 1 : 0))
        .slice(0, MAX_SCAN_FILES)
        .map(x => x.f);
    }
    components = enumerate(fsPaths, files, projectFiles.isPathInside?.bind(projectFiles) ?? (() => false), logger);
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
  const { read: readPath, release } = createReader(projectFiles, fsPaths, shared, logger, signal);
  const xmlCache = new SharedCache<XmlNode | undefined>(shared);

  // Per component: read, extract into a list of recorded changes, drop the text. Applied in component order below.
  const recorded: Array<Array<() => void>> = components.map(() => []);
  // Waves, not one closure per component: an abort stops the next wave from being queued.
  const scanComponent = async (component: SourceComponent, i: number): Promise<void> => {
    const extractor = EXTRACTORS[component.type.name];
    const paths = wanted[i];
    let texts = new Map<string, string>();
    // Abort checks sit inside the try so the finally always runs and shared refcounts are released.
    try {
      if (signal?.aborted) return;
      if (!extractor || extractor.needs === 'none') return;
      await Promise.all(paths.map(async p => texts.set(p, await readPath(p))));
      if (signal?.aborted) return;
      const events = recorded[i];
      const record = (target: Use): Use => ({
        object: n => void events.push(() => target.object(n)),
        field: (o, f) => void events.push(() => target.field(o, f)),
        validationRule: (o, rule) => void events.push(() => target.validationRule?.(o, rule))
      });
      const read: ReadText = p => (p ? (texts.get(p) ?? '') : '');
      const type = component.type.name;
      // Customer code: remember which objects it runs on (for shared-failure detection).
      const code = record(use);
      const codeSink: Use =
        type === 'ApexClass'
          ? {
              ...code,
              object: n => {
                code.object(n);
                events.push(() => runsOn(component.fullName, n));
              }
            }
          : code;
      try {
        if (type === 'ApexTrigger') {
          const object = triggerObject(read(component.content));
          events.push(() => {
            runsOn(component.fullName, object);
            componentKinds.set(component.fullName.toLowerCase(), 'trigger');
          });
        }
        if (type === 'Flow') {
          const xml = read(component.xml);
          const start = flowStartObject(xml, logger, component.xml);
          const keys = flowLabels(xml, logger, component.xml).map(normalizeFlowLabel).filter(Boolean);
          events.push(() => {
            runsOn(component.fullName, start);
            componentKinds.set(component.fullName.toLowerCase(), 'flow');
            for (const key of keys)
              labelIndex.set(key, (labelIndex.get(key) ?? new Set()).add(component.fullName.toLowerCase()));
          });
        }
        extractor({
          component,
          fullName: component.fullName,
          metadata: record(use),
          code: codeSink,
          security: record(securityUse),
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
  };
  for (let start = 0; start < components.length && !signal?.aborted; start += SCAN_WAVE) {
    await Promise.all(components.slice(start, start + SCAN_WAVE).map((c, k) => scanComponent(c, start + k)));
  }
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
  if (ignored) logger?.debug(`Ignored ${ignored} object(s) named only by security metadata for seed usage`);

  const sorted = [...names].sort();
  return {
    customObjects: sorted.filter(n => seedObjectKind(n) === 'custom'),
    standardObjects: sorted.filter(n => seedObjectKind(n) === 'standard'),
    definedObjects: sorted.filter(n => defined.has(n)),
    fieldsInUse: fields,
    objectUseCounts: useCounts,
    unseedable: sorted.flatMap(name => {
      const reason = UNSEEDABLE_STANDARD_OBJECTS.get(name);
      return reason ? [{ name, reason }] : [];
    }),
    validationRules: rules,
    flowLabels: labelIndex,
    components: componentObjects,
    componentKinds
  };
}
