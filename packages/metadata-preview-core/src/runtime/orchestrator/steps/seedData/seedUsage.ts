import { ComponentSet, SourceComponent } from '@salesforce/source-deploy-retrieve';
import { ILogger } from '../../../../sdk/logger';
import { IProjectFiles } from '../../../../sdk/projectFiles';
import { EXTRACTORS, ReadText, Use } from './seedUsageExtractors';

/**
 * Setup and system objects that are never worth seeding, even when the project
 * touches them (a layout on User, a lookup to Group, ...).
 */
export const BLOCKED_STANDARD_OBJECTS = new Set([
  'Attachment',
  'BusinessHours',
  'ContentDocument',
  'ContentDocumentLink',
  'ContentVersion',
  'Document',
  'Group',
  'GroupMember',
  'Organization',
  'PermissionSet',
  'PermissionSetAssignment',
  'Profile',
  'Queue',
  'RecordType',
  'StaticResource',
  'User',
  'UserRole'
]);

/** Objects and fields the project uses, read from its source. */
export interface ProjectUsage {
  /** Custom objects (`__c`) the project defines or references. */
  customObjects: string[];
  /** Standard objects the project references (minus the non-seedable blocklist). */
  standardObjects: string[];
  /** Objects with a CustomObject definition in the project source (custom or standard customizations). */
  definedObjects: string[];
  /** Per object, field API names the project references, lowercased. */
  fieldsInUse: Map<string, Set<string>>;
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
  if (name.endsWith('__c')) return 'custom';
  if (!name.includes('__') && !BLOCKED_STANDARD_OBJECTS.has(name)) return 'standard';
  return 'excluded';
}

/** Valid object/field API name; anything else (formulas, paths, placeholders) is dropped. */
const isName = (name: string): boolean => /^[A-Za-z][A-Za-z0-9_]*$/.test(name);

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

/**
 * Load the files a component's extractor may read, through `IProjectFiles.readFile`
 * (never `fs`). A host without `readFile`, or an unreadable file, yields no text.
 */
async function loadTexts(c: SourceComponent, projectFiles: IProjectFiles): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  if (!projectFiles.readFile) return texts;
  let walked: string[] = [];
  try {
    walked = c.walkContent().filter(p => BUNDLE_FILE_RE.test(p));
  } catch {
    // no bundle content
  }
  const paths = [c.xml, c.content, ...walked].filter((p): p is string => !!p);
  await Promise.all(
    [...new Set(paths)].map(async p => {
      try {
        texts.set(p, await projectFiles.readFile!(p));
      } catch {
        // missing, unreadable or a folder: treated as no text
      }
    })
  );
  return texts;
}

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
 * from describe, so objects found this way still insert. Object names are
 * matched case-insensitively (Apex is); metadata casing wins over code casing.
 * Malformed XML files are logged to `logger` and skipped.
 */
export async function scanProjectUsage(
  fsPaths: string[],
  projectFiles: IProjectFiles,
  logger?: ILogger
): Promise<ProjectUsage> {
  // Keyed by lowercase name; `names` keeps the display casing.
  const names = new Map<string, string>();
  const defined = new Set<string>();
  const fields = new Map<string, Set<string>>();
  const addObject = (name: string, fromMetadata = false): string | undefined => {
    if (!isName(name)) return undefined;
    const key = name.toLowerCase();
    if (fromMetadata || !names.has(key)) names.set(key, name);
    return key;
  };
  const addField = (object: string, field: string, fromMetadata = false): void => {
    const key = addObject(object, fromMetadata);
    if (!key || !isName(field)) return;
    if (!fields.has(key)) fields.set(key, new Set());
    fields.get(key)!.add(field.toLowerCase());
  };
  const metadata: Use = { object: n => void addObject(n, true), field: (o, f) => addField(o, f, true) };
  const code: Use = { object: n => void addObject(n), field: (o, f) => addField(o, f) };

  const components = ComponentSet.fromSource(fsPaths).getSourceComponents().toArray().flatMap(walk);
  for (const component of components) {
    const texts = await loadTexts(component, projectFiles);
    const read: ReadText = p => (p ? (texts.get(p) ?? '') : '');
    if (component.type.name === 'CustomObject') {
      const key = addObject(component.fullName, true);
      if (key) defined.add(key);
    }
    try {
      EXTRACTORS[component.type.name]?.({ component, fullName: component.fullName, metadata, code, read, logger });
    } catch {
      // One unreadable or odd component must not stop the scan.
    }
  }

  const sorted = [...names.values()].sort();
  return {
    customObjects: sorted.filter(n => seedObjectKind(n) === 'custom'),
    standardObjects: sorted.filter(n => seedObjectKind(n) === 'standard'),
    definedObjects: sorted.filter(n => defined.has(n.toLowerCase())),
    fieldsInUse: new Map([...fields].map(([key, value]) => [names.get(key)!, value]))
  };
}
