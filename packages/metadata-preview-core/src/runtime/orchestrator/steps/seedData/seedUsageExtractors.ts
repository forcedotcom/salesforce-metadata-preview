import { SourceComponent } from '@salesforce/source-deploy-retrieve';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { ILogger } from '../../../../sdk/logger';

/** Sink for what an extractor finds. */
export interface Use {
  object(name: string): void;
  field(object: string, field: string): void;
}

/** What an extractor gets for one source component. */
export interface ExtractContext {
  component: SourceComponent;
  fullName: string;
  /** From declarative metadata (the object-meta.xml, a layout, ...). Its casing wins over code. */
  metadata: Use;
  /** From code heuristics (Apex, Flow, markup). */
  code: Use;
  /** Text of a file the scanner already loaded through `IProjectFiles`; '' when unknown or unreadable. */
  read: ReadText;
  /** Where malformed files are reported. */
  logger?: ILogger;
}

/** Sync lookup into the file texts the scanner loaded up front via `IProjectFiles.readFile`. */
export type ReadText = (path: string | undefined) => string;

export type Extractor = (ctx: ExtractContext) => void;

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
  processEntities: { enabled: true, maxTotalExpansions: 50000 }
});

/** Parse XML text into the document element's content. Undefined for empty or malformed input (logged). */
export function parseXmlText(xml: string, label: string, logger?: ILogger): XmlNode | undefined {
  if (!xml) return undefined;
  try {
    const valid = XMLValidator.validate(xml);
    if (valid !== true) {
      logger?.warn(`Skipping malformed XML ${label}: ${valid.err.msg} (line ${valid.err.line})`);
      return undefined;
    }
    return Object.values(parser.parse(xml) as Record<string, XmlNode>)[0];
  } catch (error) {
    // e.g. the entity expansion limit
    logger?.warn(`Skipping unparseable XML ${label}: ${(error as Error).message}`);
    return undefined;
  }
}

/** Read and parse one XML file. Never throws. */
export const parseXml = (read: ReadText, path: string | undefined, logger?: ILogger): XmlNode | undefined =>
  parseXmlText(read(path), path ?? '', logger);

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

/** An API name: letters, digits, underscores; `ns__Obj__c` is fine. Anything else is not an object/field. */
export const isApiName = (name: string): boolean => /^[A-Za-z][A-Za-z0-9_]*$/.test(name);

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

export function applyRef(use: Use, value: string, primary: string | undefined, mode: RefMode): void {
  const v = value.trim();
  if (!v || v.startsWith('$') || v.includes('{') || v.includes(' ')) return;
  const parts = v.split(/[.$]/).filter(Boolean);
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
  return ({ component, fullName, metadata, read, logger }) => {
    const xml = parseXml(read, component.xml, logger);
    if (xml === undefined) return;
    const ctx: XmlContext = { fullName, xml, use: metadata };
    const primary = spec.object?.(ctx);
    if (primary) metadata.object(primary);
    for (const o of spec.objects?.(ctx) ?? []) if (o) metadata.object(o);
    for (const tag of spec.objectTags ?? []) for (const o of tagValues(xml, tag)) metadata.object(o);
    for (const [mode, tags] of Object.entries(spec.fields ?? {}) as [RefMode, string[]][]) {
      for (const tag of tags) for (const v of tagValues(xml, tag)) applyRef(metadata, v, primary, mode);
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
  };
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

const PERMISSION_SPEC: XmlSpec = {
  objectTags: ['object'],
  fields: { qualified: ['field'] }
};

const XML_SPECS: Record<string, XmlSpec> = {
  // --- object and its children (objects/<Obj>/...) -------------------------
  CustomObject: {
    object: fromFullName,
    fields: {
      plain: ['customTabListAdditionalFields', 'searchResultsAdditionalFields', 'lookupDialogsAdditionalFields']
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
      for (const t of tagValues(ctx.xml, 'reportType'))
        for (const m of t.matchAll(/\b(\w+__c)\b/g)) ctx.use.object(m[1]);
    }
  },
  ReportType: {
    objectTags: ['baseObject'],
    custom: ctx => {
      for (const block of blocks(ctx.xml, 'columns')) {
        const table = textsAt(block, 'table')[0]?.split(/[.$]/)[0];
        const field = textsAt(block, 'field')[0];
        if (table) ctx.use.object(table);
        if (table && field) ctx.use.field(table, field);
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
        const name = tab.startsWith('standard-') ? tab.slice('standard-'.length) : tab;
        if (name.endsWith('__c') || tab.startsWith('standard-')) ctx.use.object(name);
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

/** A static SOQL query in brackets: `[SELECT ... FROM Obj ...]`. */
const APEX_SOQL_RE = /\[\s*SELECT\b([^[\]]*)\]/gi;
const SOQL_SELECT_RE = /^\s*([\s\S]+?)\s+FROM\s+(\w+)/i;
const SUBQUERY_RE = /\([^()]*\)/;
const APEX_TRIGGER_RE = /\btrigger\s+\w+\s+on\s+(\w+)/i;
/** `new Obj(Field = ...)`; name=value constructor args only exist for sObjects. */
const APEX_NEW_SOBJECT_RE = /\bnew\s+(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)/g;
const APEX_ASSIGN_RE = /(\w+)\s*=(?!=)/g;
/** `Account.SObjectType`, `Schema.SObjectType.Account.fields.Name`. */
const APEX_SOBJECTTYPE_RE = /\b(\w+)\.SObjectType\b/g;
const APEX_SCHEMA_RE = /\bSObjectType\.(\w+)(?:\.fields\.(\w+))?/g;
/** `Car__c.Name__c`: a custom field on a custom object, written out. */
const APEX_CUSTOM_FIELD_RE = /\b(\w+__c)\.(\w+__c)\b/g;

/** Apex heuristic: static SOQL select lists, triggers, sObject constructors, type tokens. Plain fields only. */
export function scanApex(source: string, use: Use): void {
  const trigger = source.match(APEX_TRIGGER_RE);
  if (trigger) use.object(trigger[1]);
  for (const [, body] of source.matchAll(APEX_SOQL_RE)) {
    let query = body;
    // Drop subqueries, innermost first, so the outer FROM is the one matched.
    while (SUBQUERY_RE.test(query)) query = query.replace(SUBQUERY_RE, '');
    const select = query.match(SOQL_SELECT_RE);
    if (!select) continue;
    use.object(select[2]);
    for (const token of select[1].split(',').map(t => t.trim())) {
      if (PLAIN_FIELD_RE.test(token) && token.toLowerCase() !== 'id') use.field(select[2], token);
    }
  }
  for (const [, object, args] of source.matchAll(APEX_NEW_SOBJECT_RE)) {
    for (const [, field] of args.matchAll(APEX_ASSIGN_RE)) use.field(object, field);
  }
  for (const [, object] of source.matchAll(APEX_SOBJECTTYPE_RE)) {
    if (object !== 'Schema' && object !== 'fields') use.object(object);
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
/** `$Record.Field`, not `$Record.Parent__r.Field` (a relationship path). */
const FLOW_RECORD_FIELD_RE = /\$Record\.(\w+)\b(?!\.)/g;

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
    for (const text of allStrings(root)) {
      for (const [, field] of text.matchAll(FLOW_RECORD_FIELD_RE)) use.field(startObject, field);
    }
  }
}

const LWC_SCHEMA_RE = /@salesforce\/schema\/(\w+)(?:\.(\w+))?/g;
const FORM_ELEMENT_RE =
  /<(?:lightning-(?:record-form|record-edit-form|record-view-form)|(?:lightning|force):(?:recordForm|recordEdit|recordData|recordEditForm|recordViewForm))\b[^>]*>/g;
const FIELD_ELEMENT_RE = /<lightning-(?:input|output)-field\b[^>]*>/g;

const attr = (element: string, names: string[]): string | undefined => {
  for (const name of names) {
    const m = element.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`));
    if (m && !m[1].includes('{')) return m[1].trim();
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
  const object = source.match(/\bstandardController\s*=\s*"(\w+)"/i)?.[1];
  if (!object) return;
  use.object(object);
  for (const m of source.matchAll(new RegExp(`\\{!\\s*${object}\\.(\\w+)\\s*\\}`, 'gi'))) use.field(object, m[1]);
}

const AURA_TYPE_RE = /<aura:attribute\b[^>]*\btype\s*=\s*"(\w+__c)"/g;
const AURA_DESIGN_OBJECT_RE = /<sfdc:object>\s*(\w+)\s*<\/sfdc:object>/g;

const codeExtractors: Record<string, Extractor> = {
  ApexClass: ({ component, code, read }) => scanApex(read(component.content), code),
  ApexTrigger: ({ component, code, read }) => scanApex(read(component.content), code),
  Flow: ({ component, code, read, logger }) => scanFlow(read(component.xml), code, logger, component.xml),
  ApexPage: ({ component, code, read }) => scanVisualforce(read(component.content), code),
  ApexComponent: ({ component, code, read }) => scanVisualforce(read(component.content), code),
  LightningComponentBundle: ({ component, metadata, code, read, logger }) => {
    const config = parseXml(read, component.xml, logger);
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
  },
  AuraDefinitionBundle: ({ component, code, read }) => {
    for (const file of component.walkContent()) {
      const text = /\.(cmp|app|design)$/.test(file) ? read(file) : '';
      if (!text) continue;
      for (const m of text.matchAll(AURA_TYPE_RE)) code.object(m[1]);
      for (const m of text.matchAll(AURA_DESIGN_OBJECT_RE)) code.object(m[1]);
      scanForms(text, code);
    }
  }
};

/** One extractor per SDR metadata type name. Add a row to teach the scanner a new type. */
export const EXTRACTORS: Record<string, Extractor> = {
  ...Object.fromEntries(Object.entries(XML_SPECS).map(([type, spec]) => [type, xmlExtractor(spec)])),
  ...codeExtractors
};
