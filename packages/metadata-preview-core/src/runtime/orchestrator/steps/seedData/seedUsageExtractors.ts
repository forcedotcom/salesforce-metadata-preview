import { SourceComponent } from '@salesforce/source-deploy-retrieve';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { ILogger } from '../../../../sdk/logger';

/** Sink for what an extractor finds. */
export interface Use {
  object(name: string): void;
  field(object: string, field: string): void;
}

/** A custom field type read from project source; only string, date and number kinds. */
export interface LocalFieldDef {
  kind: 'string' | 'date' | 'datetime' | 'int' | 'double' | 'currency' | 'percent';
  length?: number;
  precision?: number;
  scale?: number;
}

/** What an extractor gets for one source component. */
export interface ExtractContext {
  component: SourceComponent;
  fullName: string;
  /** From declarative metadata (the object-meta.xml, a layout, ...). Its casing wins over code. */
  metadata: Use;
  /** From code heuristics (Apex, Flow, markup). */
  code: Use;
  /**
   * From security metadata (Profile, PermissionSet). Weakest signal: the scanner
   * only keeps its fields, and only for objects other extractors found.
   */
  security: Use;
  /** Records the typed definition of a custom field of `object`. */
  localField: (object: string, field: string, def: LocalFieldDef) => void;
  /** Records the type of the `<nameField>` of `object` (`Text`, `AutoNumber`). */
  localNameType: (object: string, type: string) => void;
  /** Text of a file the scanner already loaded through `IProjectFiles`; '' when unknown or unreadable. */
  read: ReadText;
  /** Where malformed files are reported. */
  logger?: ILogger;
  /** Scan-wide parsed-XML cache keyed by path, so a parent file shared by many children is parsed (and a bad one logged) once. */
  xmlCache?: Map<string, XmlNode | undefined>;
}

/** Sync lookup into the file texts the scanner loaded up front via `IProjectFiles.readFile`. */
export type ReadText = (path: string | undefined) => string;

/**
 * What an extractor reads, so the scanner loads only that:
 * `xml` the component's meta/definition XML, `content` its single content file,
 * `bundle` the code files inside an LWC/Aura bundle, `none` nothing.
 */
export type Need = 'xml' | 'content' | 'bundle' | 'none';

export type Extractor = ((ctx: ExtractContext) => void) & { needs: Need | Need[] };

/** Attach the `needs` declaration to an extractor function. */
const needing = (needs: Need | Need[], fn: (ctx: ExtractContext) => void): Extractor => Object.assign(fn, { needs });

// ---------------------------------------------------------------------------
// XML helpers. Metadata XML is parsed with fast-xml-parser; code and the
// formula/merge-field text inside parsed string values are still scanned with
// regex. A malformed file is logged and skipped.
// ---------------------------------------------------------------------------

/** A parsed element: its text, a list of repeats, or its children by tag name. */
export type XmlNode = string | XmlNode[] | { [tag: string]: XmlNode };

/** Values stay strings, attributes and the XML declaration are dropped, comments never appear, CDATA is plain text. */
const parser = new XMLParser({
  parseTagValue: false,
  ignoreAttributes: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: true,
  // Files with a DOCTYPE/ENTITY are rejected before parsing, so only the five built-in entities can occur.
  // They cannot nest or grow, so no expansion count cap is needed.
  processEntities: { enabled: true }
});

/** Custom entities need a DOCTYPE/ENTITY declaration; metadata XML never has one. */
const DOCTYPE_RE = /<!\s*(?:DOCTYPE|ENTITY)\b/i;

/** Parse XML text into the document element's content. Undefined for empty or malformed input (logged). */
export function parseXmlText(xml: string, label: string, logger?: ILogger): XmlNode | undefined {
  if (!xml) return undefined;
  if (DOCTYPE_RE.test(xml)) {
    logger?.warn(`Skipping XML ${label}: DOCTYPE/ENTITY declarations are not allowed`);
    return undefined;
  }
  try {
    const valid = XMLValidator.validate(xml);
    if (valid !== true) {
      logger?.warn(`Skipping malformed XML ${label}: ${valid.err.msg} (line ${valid.err.line})`);
      return undefined;
    }
    return Object.values(parser.parse(xml) as Record<string, XmlNode>)[0];
  } catch (error) {
    logger?.warn(`Skipping unparseable XML ${label}: ${(error as Error).message}`);
    return undefined;
  }
}

/** Read and parse one XML file. Never throws. */
export function parseXml(
  read: ReadText,
  path: string | undefined,
  logger?: ILogger,
  cache?: Map<string, XmlNode | undefined>
): XmlNode | undefined {
  if (path && cache?.has(path)) return cache.get(path);
  const parsed = parseXmlText(read(path), path ?? '', logger);
  if (path) cache?.set(path, parsed);
  return parsed;
}

/** One value or a list of repeats -> always a list. */
export const ensureArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const isElement = (node: XmlNode): node is { [tag: string]: XmlNode } =>
  typeof node === 'object' && !Array.isArray(node);

/** Every element named `tag`, at any depth. Matches nested inside matches are found too. */
export function descendants(node: XmlNode, tag: string): XmlNode[] {
  const found: XmlNode[] = [];
  const visit = (n: XmlNode): void => {
    if (typeof n === 'string') return;
    if (Array.isArray(n)) return n.forEach(visit);
    for (const [name, child] of Object.entries(n)) {
      if (name === tag) found.push(...ensureArray(child));
      visit(child);
    }
  };
  visit(node);
  return found;
}

/** Elements reached by following `path` through direct children, repeats flattened. */
export const at = (node: XmlNode, ...path: string[]): XmlNode[] =>
  path.reduce<XmlNode[]>((nodes, tag) => nodes.flatMap(n => (isElement(n) ? ensureArray(n[tag]) : [])), [node]);

const textOf = (nodes: XmlNode[]): string[] =>
  nodes
    .filter((n): n is string => typeof n === 'string')
    .map(t => t.trim())
    .filter(Boolean);

/** Text of every `<tag>` at any depth, trimmed, empties dropped. */
export const tagValues = (node: XmlNode, tag: string): string[] => textOf(descendants(node, tag));

/** Text of the elements at `path` (direct children), trimmed, empties dropped. */
export const textsAt = (node: XmlNode, ...path: string[]): string[] => textOf(at(node, ...path));

/** The elements named `tag` that have children (not plain text or empty). */
export const blocks = (node: XmlNode, tag: string): XmlNode[] => descendants(node, tag).filter(isElement);

export const firstTag = (node: XmlNode, tag: string): string | undefined => tagValues(node, tag)[0];

/** Every non-empty text value in the tree: where formulas and merge fields live. */
export function* allStrings(node: XmlNode): Generator<string> {
  if (typeof node === 'string') {
    if (node) yield node;
    return;
  }
  for (const child of Array.isArray(node) ? node : Object.values(node)) yield* allStrings(child);
}

/** Every element (a node with child tags) in the tree, including the given one. */
export function* allElements(node: XmlNode): Generator<{ [tag: string]: XmlNode }> {
  if (typeof node === 'string') return;
  if (Array.isArray(node)) {
    for (const child of node) yield* allElements(child);
    return;
  }
  yield node;
  for (const child of Object.values(node)) yield* allElements(child);
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** `Account.Tier__c` -> `Account`. Undefined when there is no dot (global metadata). */
export const dotPrefix = (fullName: string): string | undefined =>
  fullName.includes('.') ? fullName.split('.')[0] : undefined;

/** `Contact-Contact Layout` -> `Contact` (names may be percent-encoded). */
export const dashPrefix = (fullName: string): string | undefined =>
  fullName.includes('-') ? safeDecode(fullName.split('-')[0]) : undefined;

/** Reference modes for a field value:
 * - plain: a field of the primary object. `ACCOUNT.NAME` and `Record.Industry` keep the last segment; deeper paths are skipped.
 * - qualified: `Obj.Field`, `Obj$Field` or a bare `Field` (primary). `Obj.Rel__r.Field` yields the relationship field.
 * - loose: like qualified, but only trusts custom names (reports mix `ACCOUNT.NAME` with `Obj__c.Field__c`). */
export type RefMode = 'plain' | 'qualified' | 'loose';

const isAllUpper = (s: string): boolean => s === s.toUpperCase();

export function applyRef(
  use: Use,
  value: string,
  primary: string | undefined,
  mode: RefMode,
  onError?: (error: unknown) => void
): void {
  // Guarded per ref: one throwing sink or bad value must not abandon the component's other refs.
  try {
    applyRefUnsafe(use, value, primary, mode);
  } catch (error) {
    onError?.(error);
  }
}

function applyRefUnsafe(use: Use, value: string, primary: string | undefined, mode: RefMode): void {
  const v = value.trim();
  if (!v || v.startsWith('$') || v.includes('{') || v.includes(' ')) return;
  const parts = v.split(/[.$]/).filter(Boolean);
  if (parts.length === 0) return; // only separators, e.g. '.' or '..'
  if (mode === 'plain') {
    if (primary && parts.length <= 2 && !(parts.length === 2 && parts[0].endsWith('__r')))
      use.field(primary, parts[parts.length - 1]);
    return;
  }
  if (parts.length === 1) {
    if (mode === 'qualified' && primary) use.field(primary, parts[0]);
    return;
  }
  const [object, second] = parts;
  const field = parts.length === 2 ? second : second.endsWith('__r') ? second.replace(/__r$/, '__c') : undefined;
  if (mode === 'loose' && !(object.endsWith('__c') || (field?.endsWith('__c') && !isAllUpper(object)))) return;
  use.object(object);
  if (field) use.field(object, field);
}

/** `{!Obj.Field}` and `{{{Obj.Field}}}` merge fields. */
const MERGE_FIELD_RE = /\{{1,3}!?\s*([A-Za-z]\w*)\.(\w+)\s*\}{1,3}/g;

// ---------------------------------------------------------------------------
// Declarative XML extractors
// ---------------------------------------------------------------------------

interface XmlContext {
  fullName: string;
  /** The parsed document element. */
  xml: XmlNode;
  use: Use;
  localField: ExtractContext['localField'];
  localNameType: ExtractContext['localNameType'];
}

interface XmlSpec {
  /** The object the file is about; field tags below refer to it. */
  object?: (ctx: XmlContext) => string | undefined;
  /** Other objects named by the path. */
  objects?: (ctx: XmlContext) => (string | undefined)[];
  /** Tags whose text is an object API name. */
  objectTags?: string[];
  /** Tags whose text is a field reference, by mode. */
  fields?: Partial<Record<RefMode, string[]>>;
  /** Tags with text holding merge fields of the primary object. */
  mergeTags?: string[];
  /** Tags with text holding merge fields of custom objects (`{!Car__c.Name__c}`). */
  customMergeTags?: string[];
  /** Route everything to the deferred `security` sink: never adds a seed target on its own. */
  security?: boolean;
  /** Anything that needs pairing of elements. */
  custom?: (ctx: XmlContext, primary: string | undefined) => void;
}

const tagObject =
  (tag: string) =>
  (ctx: XmlContext): string | undefined =>
    firstTag(ctx.xml, tag);
const fromFullName = (ctx: XmlContext): string => ctx.fullName;
const fromDot = (ctx: XmlContext): string | undefined => dotPrefix(ctx.fullName);
const fromDash = (ctx: XmlContext): string | undefined => dashPrefix(ctx.fullName);

function xmlExtractor(spec: XmlSpec): Extractor {
  return needing(
    'xml',
    ({ component, fullName, metadata: declared, security, localField, localNameType, read, logger, xmlCache }) => {
      const metadata = spec.security ? security : declared;
      const xml = parseXml(read, component.xml, logger, xmlCache);
      if (xml === undefined) return;
      const ctx: XmlContext = { fullName, xml, use: metadata, localField, localNameType };
      let warned = false; // log once per component, not per ref
      const onRefError = (error: unknown): void => {
        if (warned) return;
        warned = true;
        logger?.warn(`Skipping a bad reference in ${component.xml ?? fullName} for seed usage: ${String(error)}`);
      };
      const primary = spec.object?.(ctx);
      if (primary) metadata.object(primary);
      for (const o of spec.objects?.(ctx) ?? []) if (o) metadata.object(o);
      for (const tag of spec.objectTags ?? []) for (const o of tagValues(xml, tag)) metadata.object(o);
      for (const [mode, tags] of Object.entries(spec.fields ?? {}) as [RefMode, string[]][]) {
        for (const tag of tags) for (const v of tagValues(xml, tag)) applyRef(metadata, v, primary, mode, onRefError);
      }
      for (const tag of [...(spec.mergeTags ?? []), ...(spec.customMergeTags ?? [])]) {
        const customOnly = spec.customMergeTags?.includes(tag) ?? false;
        for (const text of tagValues(xml, tag)) {
          for (const [, object, field] of text.matchAll(MERGE_FIELD_RE)) {
            if (customOnly ? object.endsWith('__c') : primary && object.toLowerCase() === primary.toLowerCase()) {
              metadata.field(object, field);
            }
          }
        }
      }
      spec.custom?.(ctx, primary);
    }
  );
}

/** `X` or `Xs` for a `ns__Obj__ChangeEvent` selected entity -> the object. */
const fromChangeEvent = (entity: string): string | undefined => {
  if (entity.endsWith('__ChangeEvent')) return `${entity.slice(0, -'__ChangeEvent'.length)}__c`;
  if (entity.endsWith('ChangeEvent')) return entity.slice(0, -'ChangeEvent'.length);
  return undefined;
};

/** Pair an object element with field elements inside each block. */
const pairInBlocks = (
  ctx: XmlContext,
  blockTag: string,
  objectTag: string,
  fieldTags: string[],
  fallbackObject?: string
): void => {
  for (const block of blocks(ctx.xml, blockTag)) {
    const object = textsAt(block, objectTag)[0] ?? fallbackObject;
    if (!object) continue;
    ctx.use.object(object);
    for (const tag of fieldTags) for (const f of textsAt(block, tag)) applyRef(ctx.use, f, object, 'plain');
  }
};

const COMPONENT_PROPERTIES = new Set(['objectApiName', 'entityName', 'parentFieldApiName']);

/** Text types only. Email and Url are left out: the org validates their format, so generic text would fail. */
const STRING_TYPES = new Set(['Text', 'TextArea', 'LongTextArea', 'Phone']);
const LOCAL_TEXT_LENGTH = 255;

const toInt = (text: string | undefined): number | undefined => {
  const n = text === undefined ? NaN : Number(text);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/** Typed definition of a CustomField; undefined for kinds the fallback does not model (such fields are dropped from the fallback schema). */
export function localFieldDef(xml: XmlNode): LocalFieldDef | undefined {
  // Formula and roll-up fields are not writable.
  if (firstTag(xml, 'formula') !== undefined || firstTag(xml, 'summaryForeignKey') !== undefined) return undefined;
  const type = firstTag(xml, 'type');
  if (!type) return undefined;
  if (STRING_TYPES.has(type)) return { kind: 'string', length: toInt(firstTag(xml, 'length')) || LOCAL_TEXT_LENGTH };
  if (type === 'Date') return { kind: 'date' };
  if (type === 'DateTime') return { kind: 'datetime' };
  if (type === 'Number' || type === 'Currency' || type === 'Percent') {
    const precision = toInt(firstTag(xml, 'precision'));
    const scale = toInt(firstTag(xml, 'scale'));
    const kind = type === 'Currency' ? 'currency' : type === 'Percent' ? 'percent' : scale ? 'double' : 'int';
    const def: LocalFieldDef = { kind };
    if (precision) def.precision = precision;
    if (kind !== 'int' && scale !== undefined) def.scale = scale;
    return def;
  }
  return undefined;
}

const PERMISSION_SPEC: XmlSpec = {
  security: true,
  objectTags: ['object'],
  fields: { qualified: ['field'] }
};

const XML_SPECS: Record<string, XmlSpec> = {
  // --- object and its children (objects/<Obj>/...) -------------------------
  CustomObject: {
    object: fromFullName,
    fields: {
      plain: ['customTabListAdditionalFields', 'searchResultsAdditionalFields', 'lookupDialogsAdditionalFields']
    },
    custom: (ctx, primary) => {
      // The Name field is AutoNumber on some objects; the fallback schema must not write to it.
      const nameType = blocks(ctx.xml, 'nameField')
        .map(b => firstTag(b, 'type'))
        .find(Boolean);
      if (primary && nameType) ctx.localNameType(primary, nameType);
    }
  },
  CustomField: {
    object: fromDot,
    objectTags: ['referenceTo'],
    fields: {
      plain: ['controllingField', 'metadataRelationshipControllingField'],
      // summarizedField / summaryForeignKey / lookup and roll-up filter items: `Child__c.Field`
      qualified: ['summarizedField', 'summaryForeignKey', 'field']
    },
    custom: ctx => {
      const dot = ctx.fullName.indexOf('.');
      if (dot > 0) ctx.use.field(ctx.fullName.slice(0, dot), ctx.fullName.slice(dot + 1));
      const target = firstTag(ctx.xml, 'referenceTo');
      const targetField = firstTag(ctx.xml, 'referenceTargetField');
      if (target && targetField) ctx.use.field(target, targetField);
      const def = localFieldDef(ctx.xml);
      if (def && dot > 0) ctx.localField(ctx.fullName.slice(0, dot), ctx.fullName.slice(dot + 1), def);
    }
  },
  ValidationRule: { object: fromDot, fields: { plain: ['errorDisplayField'] } },
  RecordType: { object: fromDot, fields: { plain: ['picklist'] } },
  BusinessProcess: { object: fromDot },
  SharingReason: { object: fromDot },
  CompactLayout: { object: fromDot, fields: { plain: ['fields'] } },
  ListView: { object: fromDot, fields: { plain: ['columns', 'field'] } },
  WebLink: { object: fromDot, mergeTags: ['url'] },
  FieldSet: { object: fromDot, fields: { plain: ['field'] } },

  // --- layouts and pages ---------------------------------------------------
  Layout: { object: fromDash, objectTags: ['relatedSourceEntity'], fields: { plain: ['field'] } },
  FlexiPage: {
    object: tagObject('sobjectType'),
    fields: { plain: ['fieldItem'] },
    custom: (ctx, primary) => {
      // visibility rules: {!Record.Field}, found in any string value
      if (primary) {
        for (const text of allStrings(ctx.xml)) {
          for (const m of text.matchAll(/\{!\s*Record\.(\w+)\s*\}/g)) ctx.use.field(primary, m[1]);
        }
      }
      // component properties: an element holding <name>objectApiName</name> and <value>Account</value>
      for (const el of allElements(ctx.xml)) {
        const { name, value } = el;
        if (typeof name !== 'string' || typeof value !== 'string') continue;
        if (!COMPONENT_PROPERTIES.has(name.trim()) || value.includes('{')) continue;
        if (name.trim() === 'parentFieldApiName') applyRef(ctx.use, value, undefined, 'qualified');
        else ctx.use.object(value.trim());
      }
    }
  },
  QuickAction: {
    // Object-scoped actions are `Obj.Action`; fields belong to the target object.
    object: ctx => firstTag(ctx.xml, 'targetObject') ?? dotPrefix(ctx.fullName),
    objects: ctx => [dotPrefix(ctx.fullName)],
    fields: { plain: ['field', 'targetParentField'] }
  },

  // --- automation ----------------------------------------------------------
  Workflow: {
    object: fromFullName,
    objectTags: ['targetObject'],
    fields: { qualified: ['field'], plain: ['fields'] }
  },
  ApprovalProcess: {
    object: fromDot,
    fields: { qualified: ['field'], plain: ['userHierarchyField'] }
  },
  AssignmentRules: { object: fromFullName, fields: { qualified: ['field'] } },
  // Internals not verified: object from the file name only.
  EscalationRules: { object: fromFullName },
  AutoResponseRules: { object: fromFullName },
  SharingRules: { object: fromFullName, fields: { qualified: ['field'] } },
  DuplicateRule: {
    object: fromDot,
    objectTags: ['matchRuleSObjectType'],
    custom: ctx => {
      pairInBlocks(ctx, 'duplicateRuleFilterItems', 'table', ['field']);
      for (const block of blocks(ctx.xml, 'objectMapping')) {
        const input = textsAt(block, 'inputObject')[0];
        const output = textsAt(block, 'outputObject')[0];
        if (input) ctx.use.object(input);
        if (output) ctx.use.object(output);
        for (const f of tagValues(block, 'inputField')) if (input) applyRef(ctx.use, f, input, 'plain');
        for (const f of tagValues(block, 'outputField')) if (output) applyRef(ctx.use, f, output, 'plain');
      }
    }
  },
  MatchingRules: { object: fromFullName, fields: { plain: ['fieldName'] } },
  Territory2Rule: { object: tagObject('objectType'), fields: { qualified: ['field'] } },
  Queue: { objectTags: ['sobjectType'] },
  EntitlementProcess: { object: tagObject('SObjectType'), fields: { plain: ['entryStartDateField'] } },
  RestrictionRule: { object: tagObject('targetEntity') },
  FieldRestrictionRule: { object: tagObject('targetEntity') },
  AnimationRule: { object: tagObject('sobjectType'), fields: { plain: ['targetField'] } },

  // --- security ------------------------------------------------------------
  Profile: PERMISSION_SPEC,
  PermissionSet: PERMISSION_SPEC,
  MutingPermissionSet: PERMISSION_SPEC,

  // --- reporting -----------------------------------------------------------
  Report: {
    fields: { loose: ['field', 'column'] },
    custom: ctx => {
      // Only $-prefixed segments (CustomEntity$Car__c, ...$Car__c$Part__c) are objects.
      // A bare X__c is a custom report type, not an object; the ReportType extractor
      // reads its baseObject from the report type's own file.
      for (const t of tagValues(ctx.xml, 'reportType'))
        for (const m of t.matchAll(/\$(\w+__(?:c|x))\b/g)) ctx.use.object(m[1]);
    }
  },
  ReportType: {
    objectTags: ['baseObject'],
    custom: ctx => {
      for (const block of blocks(ctx.xml, 'columns')) {
        const raw = textsAt(block, 'table')[0] ?? '';
        const field = textsAt(block, 'field')[0];
        const segs = raw.split(/[.$]/).filter(Boolean);
        if (segs[0]) ctx.use.object(segs[0]);
        // Fields on multi-segment paths (Account.Contacts) belong to a related object that needs describe to
        // resolve; described objects populate all fields anyway, so only a single-segment table records its field.
        if (segs.length === 1 && field) ctx.use.field(segs[0], field);
      }
    }
  },
  Dashboard: { fields: { loose: ['column', 'fieldName'] } },
  AnalyticSnapshot: { object: tagObject('targetObject'), fields: { plain: ['targetField'] } },
  EmailTemplate: { customMergeTags: ['subject', 'description'] },

  // --- apps, tabs, paths ---------------------------------------------------
  CustomApplication: {
    objectTags: ['pageOrSobjectType'],
    custom: ctx => {
      for (const tab of tagValues(ctx.xml, 'tabs')) {
        // standard-* tabs (standard-home, standard-report, standard-File...) are not objects: drop them.
        if (!tab.startsWith('standard-') && tab.endsWith('__c')) ctx.use.object(tab);
      }
    }
  },
  CustomTab: {
    custom: ctx => {
      if (firstTag(ctx.xml, 'customObject') === 'true') ctx.use.object(ctx.fullName);
    }
  },
  PathAssistant: { object: tagObject('entityName'), fields: { plain: ['fieldName', 'fieldNames'] } },
  DataCategoryGroup: { objectTags: ['object'] },
  CustomObjectTranslation: { object: fromDash },
  PlatformEventChannelMember: {
    custom: ctx => {
      for (const entity of tagValues(ctx.xml, 'selectedEntity')) {
        const object = fromChangeEvent(entity);
        if (object) ctx.use.object(object);
      }
    }
  },

  // --- newer types (best effort) --------------------------------------------
  BriefcaseDefinition: {
    custom: ctx => {
      for (const block of blocks(ctx.xml, 'briefcaseRules')) {
        const object = textsAt(block, 'targetEntity')[0];
        if (!object) continue;
        ctx.use.object(object);
        for (const f of textsAt(block, 'targetEntityField')) ctx.use.field(object, f);
      }
    }
  },
  TimelineObjectDefinition: { objectTags: ['baseObject'] },
  UIObjectRelationConfig: {
    objectTags: ['contextObject', 'relatedObject', 'indirectRelationshipObject'],
    custom: ctx => {
      const related = firstTag(ctx.xml, 'relatedObject');
      const indirect = firstTag(ctx.xml, 'indirectRelationshipObject');
      const direct = firstTag(ctx.xml, 'directRelationshipField');
      if (related && direct) ctx.use.field(related, direct);
      for (const tag of ['indirectObjectContextField', 'indirectObjectRelatedField']) {
        const f = firstTag(ctx.xml, tag);
        if (indirect && f) ctx.use.field(indirect, f);
      }
    }
  },
  DecisionTable: {
    object: tagObject('sourceObject'),
    fields: { plain: ['sourceFieldName'] },
    custom: (ctx, primary) => pairInBlocks(ctx, 'decisionTableParameters', 'domainObject', ['fieldName'], primary)
  },
  GenAiPromptTemplate: {
    objectTags: ['relatedEntity'],
    custom: ctx => {
      const entity = firstTag(ctx.xml, 'relatedEntity');
      const field = firstTag(ctx.xml, 'relatedField');
      if (entity && field) applyRef(ctx.use, field, entity, 'plain');
      // inputs: SOBJECT://Account/Description, found in any string value
      for (const text of allStrings(ctx.xml)) {
        for (const [, object, f] of text.matchAll(/SOBJECT:\/\/(\w+)(?:\/(\w+))?/g)) {
          ctx.use.object(object);
          if (f) ctx.use.field(object, f);
        }
      }
    }
  },
  ActionPlanTemplate: { objectTags: ['targetEntityType'] },
  ServiceChannel: { object: tagObject('relatedEntityType'), fields: { plain: ['secondaryRoutingPriorityField'] } }
};

// ---------------------------------------------------------------------------
// Code and markup heuristics
// ---------------------------------------------------------------------------

const PLAIN_FIELD_RE = /^\w+$/;

/**
 * Start of a static SOQL query in brackets: `[SELECT ...`. The closing `]` is found by
 * {@link matchBracket}, which skips string literals and balances inner brackets (`:ids[0]`).
 */
const APEX_SOQL_START_RE = /\[\s*SELECT\b/gi;
/** Start of a static SOSL search: `[FIND ...`. */
const APEX_SOSL_START_RE = /\[\s*FIND\b/gi;
const SOQL_SELECT_RE = /^\s*(\S[\s\S]*?)\s+FROM\s+(\w+)/i;
const SUBQUERY_START_RE = /\(\s*SELECT\b/iy;
/** A query longer than this is not matched; also bounds the work per `[`. */
const MAX_QUERY_CHARS = 50_000;
/** Total characters one Apex file may spend on bracket matching, so unterminated `[SELECT` runs stay linear. */
const MAX_BRACKET_SCAN_FACTOR = 20;

/** Index just past the single-quoted literal starting at `start` (handles `\'`). Unterminated: end of input. */
function skipLiteral(text: string, start: number): number {
  let k = start + 1;
  while (k < text.length && text[k] !== "'") k += text[k] === '\\' ? 2 : 1;
  return k + 1;
}

/**
 * Index of the `]` that closes the `[` at `open`, or -1. Single-quoted literals (with `\\'` escapes) are
 * skipped and inner `[ ]` pairs balanced. Linear; gives up after {@link MAX_QUERY_CHARS}.
 */
function matchBracket(text: string, open: number): number {
  const limit = Math.min(text.length, open + MAX_QUERY_CHARS);
  let depth = 0;
  for (let j = open; j < limit; j++) {
    const ch = text[j];
    if (ch === "'") j = skipLiteral(text, j) - 1;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return j;
  }
  return -1;
}

/** Bodies of `[ ... ]` blocks that start with `startRe`, in order. Total work is bounded per file. */
function bracketBodies(source: string, startRe: RegExp): string[] {
  const out: string[] = [];
  let budget = Math.max(source.length, 1) * MAX_BRACKET_SCAN_FACTOR;
  for (const m of source.matchAll(startRe)) {
    if (budget <= 0) break;
    const end = matchBracket(source, m.index);
    budget -= (end < 0 ? Math.min(source.length - m.index, MAX_QUERY_CHARS) : end - m.index) + 1;
    if (end >= 0) out.push(source.slice(m.index + m[0].length, end));
  }
  return out;
}

/** Index of the `)` closing the `(` at `open` (literals skipped), or -1. */
function matchParen(text: string, open: number): number {
  let depth = 0;
  for (let j = open; j < text.length; j++) {
    if (text[j] === "'") j = skipLiteral(text, j) - 1;
    else if (text[j] === '(') depth++;
    else if (text[j] === ')' && --depth === 0) return j;
  }
  return -1;
}

const SOSL_CLAUSE_RE = /^(\w+)(?:\s+(?:WHERE|ORDER|LIMIT|OFFSET|USING)\b.*)?$/is;

/**
 * Objects and fields of a SOSL `RETURNING Obj(Field, ...), Obj2` clause. Stops at the first token that is not
 * another returning item (`WITH`, `LIMIT`, ...).
 */
function soslReturning(body: string, use: Use): void {
  const m = /\bRETURNING\b/i.exec(body);
  if (!m) return;
  let i = m.index + m[0].length;
  for (;;) {
    const name = /\s*(\w+)/y;
    name.lastIndex = i;
    const n = name.exec(body);
    if (!n) return;
    use.object(n[1]);
    i = name.lastIndex;
    const paren = /\s*\(/y;
    paren.lastIndex = i;
    if (paren.exec(body)) {
      const open = paren.lastIndex - 1;
      const close = matchParen(body, open);
      if (close < 0) return;
      for (const token of body.slice(open + 1, close).split(',')) {
        const f = SOSL_CLAUSE_RE.exec(token.trim());
        if (f && f[1].toLowerCase() !== 'id') use.field(n[1], f[1]);
      }
      i = close + 1;
    }
    const comma = /\s*,/y;
    comma.lastIndex = i;
    if (!comma.exec(body)) return;
    i = comma.lastIndex;
  }
}

/** Apex test class: `@IsTest` (class or method level, any case, with or without arguments) or the old `testMethod` keyword. */
const APEX_TEST_RE = /@isTest\b|\btestMethod\b/i;
/** True when the source is an Apex test class. Test data factories say nothing about what the app uses. */
export const isApexTest = (source: string): boolean => APEX_TEST_RE.test(source);

/** Calls whose string argument is dynamic SOQL/SOSL. Matched against the text just before a literal. */
const APEX_DYNAMIC_CALL_TAIL_RE =
  /(?:\bDatabase\s*\.\s*(?:query|queryWithBinds|countQuery|countQueryWithBinds|getQueryLocator|getQueryLocatorWithBinds)|\bSearch\s*\.\s*query)\s*\(\s*$/i;
const APEX_QUERY_TEXT_RE = /^\s*(SELECT|FIND)\b/i;
/** How far back from a literal the call name is looked for. */
const DYNAMIC_CALL_LOOKBEHIND = 80;

interface MaskedApex {
  /** Same length and offsets as the input; comments and non-query literal contents are blanked. */
  text: string;
  /** Contents of kept literals that hold dynamic SOQL/SOSL. */
  queries: string[];
}

/**
 * One linear pass: blank `//` and block comments and the content of string literals (quotes and newlines kept),
 * except dynamic SOQL/SOSL literals. Literals end at a newline (Apex has no multi-line literals), so a stray
 * quote cannot swallow the file.
 */
export function maskApex(source: string): MaskedApex {
  const n = source.length;
  const out: string[] = [];
  const queries: string[] = [];
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) out.push(source[k] === '\n' || source[k] === '\r' ? source[k] : ' ');
  };
  let i = 0;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      let e = i;
      while (e < n && source[e] !== '\n') e++;
      blank(i, e);
      i = e;
    } else if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const e = close < 0 ? n : close + 2;
      blank(i, e);
      i = e;
    } else if (ch === "'") {
      let k = i + 1;
      while (k < n && source[k] !== "'" && source[k] !== '\n')
        k += source[k] === '\\' && source[k + 1] !== '\n' ? 2 : 1;
      const end = Math.min(k, n);
      const closed = end < n && source[end] === "'";
      const content = source.slice(i + 1, end);
      const tail = source.slice(Math.max(0, i - DYNAMIC_CALL_LOOKBEHIND), i);
      const keep = APEX_QUERY_TEXT_RE.test(content.slice(0, 200)) || APEX_DYNAMIC_CALL_TAIL_RE.test(tail);
      out.push("'");
      if (keep) {
        out.push(content);
        if (APEX_QUERY_TEXT_RE.test(content.slice(0, 200))) queries.push(content);
      } else blank(i + 1, end);
      if (closed) out.push("'");
      i = closed ? end + 1 : end;
    } else {
      out.push(ch);
      i++;
    }
  }
  return { text: out.join(''), queries };
}

function soqlUse(body: string, use: Use): void {
  // Drop subqueries so the outer FROM is the one matched.
  // Whitespace is collapsed first so the regex cannot backtrack quadratically on long runs.
  const select = stripSubqueries(body).replace(/\s+/g, ' ').match(SOQL_SELECT_RE);
  if (!select) return;
  use.object(select[2]);
  for (const field of splitSelect(select[1])) if (field.toLowerCase() !== 'id') use.field(select[2], field);
}

const APEX_TRIGGER_RE = /\btrigger\s+\w+\s+on\s+(\w+)/i;
/** `new Obj(Field = ...)`; name=value constructor args only exist for sObjects. */
const APEX_NEW_SOBJECT_RE = /\bnew\s+(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)/g;
const APEX_ASSIGN_RE = /(\w+)\s*=(?!=)/g;
/** `Account.SObjectType`, `Schema.SObjectType.Account.fields.Name`. Case-insensitive (Apex is). */
const APEX_SOBJECTTYPE_RE = /\b(\w+)\.SObjectType\b/gi;
// The lookbehind keeps `Account.SObjectType.getDescribe()` from reading `getDescribe` as an object:
// `SObjectType.` must start with `Schema.` or not follow a word char or dot (so not `x.SObjectType.Y`, `mySchema.SObjectType.Y`).
const APEX_SCHEMA_RE = /(?:\bSchema\.|(?<![\w.]))SObjectType\.(\w+)(?:\.fields\.(\w+))?/gi;
/** `Car__c.Name__c`: a custom field on a custom object, written out. */
const APEX_CUSTOM_FIELD_RE = /\b(\w+__c)\.(\w+__c)\b/g;

/** Remove balanced `(SELECT ...)` subqueries (nested ones included). Unbalanced input drops the rest, never loops. */
export function stripSubqueries(query: string): string {
  let out = '';
  let i = 0;
  while (i < query.length) {
    SUBQUERY_START_RE.lastIndex = i;
    if (query[i] === '(' && SUBQUERY_START_RE.test(query)) {
      let depth = 0;
      let j = i;
      for (; j < query.length; j++) {
        if (query[j] === "'") j = skipLiteral(query, j) - 1;
        else if (query[j] === '(') depth++;
        else if (query[j] === ')' && --depth === 0) break;
      }
      i = j + 1;
    } else {
      out += query[i++];
    }
  }
  return out;
}

/**
 * Plain field names in a SOQL select list (the text between SELECT and FROM). Subqueries are removed, the
 * list is split at paren depth 0, trailing aliases dropped and single-argument functions `fn(Field)` unwrapped.
 * Multi-arg functions, `COUNT()`, `FIELDS(...)`, TYPEOF and relationship paths yield nothing.
 */
export function splitSelect(select: string): string[] {
  const list = stripSubqueries(select).replace(/\bTYPEOF\b[\s\S]*?\bEND\b/gi, '');
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (let idx = 0; idx < list.length; idx++) {
    const ch = list[idx];
    if (ch === "'") {
      const end = skipLiteral(list, idx);
      current += list.slice(idx, end);
      idx = end - 1;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      tokens.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  tokens.push(current);
  const fields: string[] = [];
  for (const raw of tokens) {
    let token = raw.trim();
    token = token.replace(/^(\S.*?)\s+(?:AS\s+)?\w+$/i, '$1');
    const fn = token.match(/^(\w+)\s*\(\s*(\w+)\s*\)$/);
    if (fn) token = fn[1].toLowerCase() === 'fields' ? '' : fn[2];
    if (PLAIN_FIELD_RE.test(token)) fields.push(token);
  }
  return fields;
}

/** Apex heuristic: comments and ordinary string contents are masked first. Static and dynamic SOQL/SOSL select lists, triggers, sObject constructors, type tokens. Plain fields only. */
export function scanApex(raw: string, use: Use): void {
  const { text: source, queries } = maskApex(raw);
  if (isApexTest(source)) return;
  const trigger = source.match(APEX_TRIGGER_RE);
  if (trigger) use.object(trigger[1]);
  for (const body of bracketBodies(source, APEX_SOQL_START_RE)) soqlUse(body, use);
  for (const q of queries) {
    const m = APEX_QUERY_TEXT_RE.exec(q);
    if (m?.[1].toUpperCase() === 'FIND') soslReturning(q, use);
    else soqlUse(q, use);
  }
  for (const body of bracketBodies(source, APEX_SOSL_START_RE)) soslReturning(body, use);
  for (const [, object, args] of source.matchAll(APEX_NEW_SOBJECT_RE)) {
    for (const [, field] of args.matchAll(APEX_ASSIGN_RE)) use.field(object, field);
  }
  for (const [, object] of source.matchAll(APEX_SOBJECTTYPE_RE)) {
    if (!['schema', 'fields'].includes(object.toLowerCase())) use.object(object);
  }
  for (const [, object, field] of source.matchAll(APEX_SCHEMA_RE)) {
    use.object(object);
    if (field) use.field(object, field);
  }
  for (const [, object, field] of source.matchAll(APEX_CUSTOM_FIELD_RE)) use.field(object, field);
}

const FLOW_RECORD_ELEMENTS = ['recordLookups', 'recordCreates', 'recordUpdates', 'recordDeletes', 'recordChoiceSets'];
/** Where a record element keeps field names: filters, assignments, queried and sort fields. */
const FLOW_FIELD_PATHS = [
  ['filters', 'field'],
  ['inputAssignments', 'field'],
  ['outputAssignments', 'field'],
  ['queriedFields'],
  ['sortField']
];
/** `$Record.Field` or `$Record__Prior.Field`, not `$Record.Parent__r.Field` (a relationship path). */
const FLOW_RECORD_FIELD_RE = /\$Record(?:__Prior)?\.(\w+)\b(?!\.)/g;

/** Flow heuristic: record elements, SObject variables, dynamic choices, and `$Record.Field` on a record-triggered start. */
export function scanFlow(xml: string, use: Use, logger?: ILogger, label = 'flow'): void {
  const root = parseXmlText(xml, label, logger);
  if (root === undefined) return;
  for (const element of FLOW_RECORD_ELEMENTS.flatMap(tag => at(root, tag))) {
    const object = textsAt(element, 'object')[0];
    if (!object) continue;
    use.object(object);
    for (const path of FLOW_FIELD_PATHS) {
      for (const field of textsAt(element, ...path)) if (PLAIN_FIELD_RE.test(field)) use.field(object, field);
    }
  }
  for (const variable of at(root, 'variables')) {
    const type = textsAt(variable, 'objectType')[0];
    if (type && textsAt(variable, 'dataType')[0] === 'SObject') use.object(type);
  }
  for (const choice of at(root, 'dynamicChoiceSets')) {
    const object = textsAt(choice, 'picklistObject')[0] ?? textsAt(choice, 'object')[0];
    if (!object) continue;
    use.object(object);
    const picklistField = textsAt(choice, 'picklistField')[0];
    if (picklistField && PLAIN_FIELD_RE.test(picklistField)) use.field(object, picklistField);
  }
  const startObject = textsAt(root, 'start', 'object')[0];
  if (startObject) {
    use.object(startObject);
    // fieldsInUse only drives the local-type fallback (when describe fails); described objects populate all fields.
    for (const field of textsAt(root, 'start', 'filters', 'field'))
      if (PLAIN_FIELD_RE.test(field)) use.field(startObject, field);
    for (const text of allStrings(root)) {
      for (const [, field] of text.matchAll(FLOW_RECORD_FIELD_RE)) use.field(startObject, field);
    }
  }
}

const LWC_SCHEMA_RE = /@salesforce\/schema\/(\w+)(?:\.(\w+))?/g;
const FORM_ELEMENT_RE =
  /<(?:lightning-(?:record-form|record-edit-form|record-view-form)|(?:lightning|force):(?:recordForm|recordEdit|recordData|recordEditForm|recordViewForm))\b[^>]*>/g;
const FIELD_ELEMENT_RE = /<lightning-(?:input|output)-field\b[^>]*>/g;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const attr = (element: string, names: string[]): string | undefined => {
  for (const name of names) {
    const m = element.match(new RegExp(`(?<![\\w-])${escapeRe(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
    const value = m ? (m[1] ?? m[2]) : undefined;
    if (value !== undefined && !value.includes('{')) return value.trim();
  }
  return undefined;
};

/** Markup with record forms: literal `object-api-name`, `fields="A,B"`, and `<lightning-input-field field-name>`. */
function scanForms(markup: string, use: Use): void {
  const objects = new Set<string>();
  for (const el of markup.matchAll(FORM_ELEMENT_RE)) {
    const object = attr(el[0], ['object-api-name', 'objectApiName', 'sObjectName']);
    if (!object) continue;
    use.object(object);
    objects.add(object);
    const fields = attr(el[0], ['fields']);
    for (const f of fields?.split(',') ?? []) if (PLAIN_FIELD_RE.test(f.trim())) use.field(object, f.trim());
  }
  // Field elements only when the file has exactly one literal form object to attach them to.
  if (objects.size !== 1) return;
  const [object] = [...objects];
  for (const el of markup.matchAll(FIELD_ELEMENT_RE)) {
    const field = attr(el[0], ['field-name']);
    if (field && PLAIN_FIELD_RE.test(field)) use.field(object, field);
  }
}

/** Visualforce: fields of the standard controller object, `{!Obj.Field}`. */
function scanVisualforce(source: string, use: Use): void {
  const m = source.match(/\bstandardController\s*=\s*(?:"(\w+)"|'(\w+)')/i);
  const object = m ? (m[1] ?? m[2]) : undefined;
  if (!object) return;
  use.object(object);
  for (const m of source.matchAll(new RegExp(`\\{!\\s*${object}\\.(\\w+)\\s*\\}`, 'gi'))) use.field(object, m[1]);
}

const AURA_TYPE_RE = /<aura:attribute\b[^>]*\btype\s*=\s*"(\w+__c)"/g;
const AURA_DESIGN_OBJECT_RE = /<sfdc:object>\s*(\w+)\s*<\/sfdc:object>/g;

const codeExtractors: Record<string, Extractor> = {
  ApexClass: needing('content', ({ component, code, read }) => scanApex(read(component.content), code)),
  ApexTrigger: needing('content', ({ component, code, read }) => scanApex(read(component.content), code)),
  Flow: needing('xml', ({ component, code, read, logger }) =>
    scanFlow(read(component.xml), code, logger, component.xml)
  ),
  ApexPage: needing('content', ({ component, code, read }) => scanVisualforce(read(component.content), code)),
  ApexComponent: needing('content', ({ component, code, read }) => scanVisualforce(read(component.content), code)),
  LightningComponentBundle: needing(['xml', 'bundle'], ({ component, metadata, code, read, logger, xmlCache }) => {
    const config = parseXml(read, component.xml, logger, xmlCache);
    if (config !== undefined) for (const object of tagValues(config, 'object')) metadata.object(object);
    for (const file of component.walkContent()) {
      if (/\.(js|ts)$/.test(file)) {
        for (const m of read(file).matchAll(LWC_SCHEMA_RE)) {
          if (m[2]) metadata.field(m[1], m[2]);
          else metadata.object(m[1]);
        }
      } else if (file.endsWith('.html')) {
        scanForms(read(file), code);
      }
    }
  }),
  AuraDefinitionBundle: needing('bundle', ({ component, code, read }) => {
    for (const file of component.walkContent()) {
      const text = /\.(cmp|app|design)$/.test(file) ? read(file) : '';
      if (!text) continue;
      for (const m of text.matchAll(AURA_TYPE_RE)) code.object(m[1]);
      for (const m of text.matchAll(AURA_DESIGN_OBJECT_RE)) code.object(m[1]);
      scanForms(text, code);
    }
  })
};

/** One extractor per SDR metadata type name. Add a row to teach the scanner a new type. */
export const EXTRACTORS: Record<string, Extractor> = {
  ...Object.fromEntries(Object.entries(XML_SPECS).map(([type, spec]) => [type, xmlExtractor(spec)])),
  ...codeExtractors
};
