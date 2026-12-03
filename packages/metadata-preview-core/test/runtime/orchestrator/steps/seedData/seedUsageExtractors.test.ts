import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isApiName } from '../../../../../src/runtime/orchestrator/steps/seedData/seedNames';
import { ILogger } from '../../../../../src/sdk/logger';
import {
  EXTRACTORS,
  ExtractContext,
  Use,
  applyRef,
  dashPrefix,
  dotPrefix,
  scanApex,
  scanFlow,
  splitSelect,
  stripSubqueries,
  allElements,
  allStrings,
  at,
  blocks,
  descendants,
  ensureArray,
  firstTag,
  parseXml,
  parseXmlText,
  tagValues,
  textsAt
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsageExtractors';

interface Recorder extends Use {
  objects: Set<string>;
  fields: Map<string, Set<string>>;
}

/** Test reader backed by node:fs (stands in for texts loaded via IProjectFiles). */
const read = (p: string | undefined): string => {
  if (!p) return '';
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

const recorder = (): Recorder => {
  const objects = new Set<string>();
  const fields = new Map<string, Set<string>>();
  return {
    objects,
    fields,
    object: n => void objects.add(n),
    field: (o, f) => {
      if (!fields.has(o)) fields.set(o, new Set());
      fields.get(o)!.add(f);
    }
  };
};

const fieldsOf = (r: Recorder, object: string): string[] => [...(r.fields.get(object) ?? [])].sort();

describe('seed usage extractors', () => {
  let dir: string;
  let n = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'seed-extractors-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const file = (name: string, body: string): string => {
    const path = join(dir, `${n++}-${name}`);
    writeFileSync(path, body);
    return path;
  };
  const wrap = (body: string): string => `<Root xmlns="x">${body}</Root>`;

  interface Parts {
    xml?: string;
    content?: string;
    walk?: string[];
  }
  /** Run one extractor on a fake component backed by temp files. */
  const run = (
    type: string,
    fullName: string,
    parts: Parts
  ): { metadata: Recorder; code: Recorder; security: Recorder } => {
    const metadata = recorder();
    const code = recorder();
    const security = recorder();
    const ctx = {
      component: {
        xml: parts.xml === undefined ? undefined : file('meta.xml', wrap(parts.xml)),
        content: parts.content === undefined ? undefined : file('content', parts.content),
        walkContent: () => parts.walk ?? []
      },
      fullName,
      metadata,
      code,
      security,
      read
    } as unknown as ExtractContext;
    EXTRACTORS[type](ctx);
    return { metadata, code, security };
  };

  describe('helpers', () => {
    it('tagValues decodes entities, drops empties and finds repeats at any depth', () => {
      const root = parseXmlText(
        '<r><a>x &amp; &lt;y&gt; &quot;z&quot; &apos;w&apos;</a><a>  </a><b><a>deep</a></b><a/></r>',
        't'
      )!;
      expect(tagValues(root, 'a')).toEqual([`x & <y> "z" 'w'`, 'deep']);
    });

    it('ensureArray wraps single values', () => {
      expect(ensureArray(undefined)).toEqual([]);
      expect(ensureArray('a')).toEqual(['a']);
      expect(ensureArray(['a', 'b'])).toEqual(['a', 'b']);
    });

    it('descendants finds same-name tags nested inside each other', () => {
      const root = parseXmlText('<r><x><x>inner</x></x><x>two</x></r>', 't')!;
      expect(descendants(root, 'x')).toHaveLength(3);
      expect(descendants('text', 'x')).toEqual([]);
      expect(tagValues(root, 'x').sort()).toEqual(['inner', 'two']);
    });

    it('at and textsAt follow direct children only', () => {
      const root = parseXmlText(
        '<r><f><field>A</field><i><field>B</field></i></f><f><field>C</field></f><field>D</field></r>',
        't'
      )!;
      expect(textsAt(root, 'f', 'field')).toEqual(['A', 'C']);
      expect(textsAt(root, 'field')).toEqual(['D']);
      expect(at(root, 'nope', 'x')).toEqual([]);
      expect(at('text', 'x')).toEqual([]);
      expect(at(root, 'f', 'i')).toHaveLength(1);
    });

    it('blocks keeps only elements with children; firstTag takes the first text', () => {
      const root = parseXmlText('<r><b><c>1</c></b><b>plain</b><b/><b><c>2</c></b></r>', 't')!;
      expect(blocks(root, 'b')).toHaveLength(2);
      expect(firstTag(root, 'c')).toBe('1');
      expect(firstTag(root, 'zzz')).toBeUndefined();
    });

    it('allStrings and allElements walk the whole tree', () => {
      const root = parseXmlText('<r><a>1</a><b><a>2</a><a>3</a></b><c/></r>', 't')!;
      expect([...allStrings(root)]).toEqual(['1', '2', '3']);
      expect([...allStrings('')]).toEqual([]);
      expect([...allElements(root)]).toHaveLength(2);
      expect([...allElements('text')]).toEqual([]);
    });

    describe('parseXml', () => {
      const logger = () => ({ warn: jest.fn() }) as unknown as ILogger & { warn: jest.Mock };

      it('returns undefined for missing or empty files without logging', () => {
        const log = logger();
        expect(parseXml(read, undefined, log)).toBeUndefined();
        expect(parseXml(read, join(dir, 'nope.xml'), log)).toBeUndefined();
        expect(parseXmlText('', 'e', log)).toBeUndefined();
        expect(log.warn).not.toHaveBeenCalled();
      });

      it('ignores comments, attributes and the declaration; unwraps CDATA; handles self-closing tags', () => {
        const root = parseXmlText(
          '<?xml version="1.0" encoding="UTF-8"?>\n<R xmlns="x"><!-- <field>Commented__c</field> -->' +
            '<field attr="1" other=\'2\'>Real__c</field><empty/><formula><![CDATA[IF(a < b, "x", "y")]]></formula></R>',
          't'
        )!;
        expect(tagValues(root, 'field')).toEqual(['Real__c']);
        expect(tagValues(root, 'formula')).toEqual(['IF(a < b, "x", "y")']);
        expect(textsAt(root, 'empty')).toEqual([]);
      });

      it('keeps numbers and booleans as strings', () => {
        const root = parseXmlText('<r><n>007</n><b>true</b></r>', 't')!;
        expect(tagValues(root, 'n')).toEqual(['007']);
        expect(tagValues(root, 'b')).toEqual(['true']);
      });

      it('logs and skips malformed xml', () => {
        const log = logger();
        const path = file('bad.xml', '<r><a></r>');
        expect(parseXml(read, path, log)).toBeUndefined();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(`Skipping malformed XML ${path}`));
        expect(parseXmlText('<r><a></r>', 'x')).toBeUndefined();
      });

      it('rejects a file with a DOCTYPE or ENTITY declaration', () => {
        const log = logger();
        const xxe = '<!DOCTYPE r [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><r><x>&b;</x></r>';
        expect(parseXmlText(xxe, 'evil.xml', log)).toBeUndefined();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Skipping XML evil.xml: DOCTYPE'));
        expect(parseXmlText('<r><!ENTITY a "b"></r>', 'e')).toBeUndefined();
      });

      it('ignores DOCTYPE text inside CDATA or a comment, still rejects a real DOCTYPE', () => {
        const log = logger();
        expect(parseXmlText('<a><b><![CDATA[<!DOCTYPE html>]]></b></a>', 'cdata.xml', log)).toEqual({
          b: '<!DOCTYPE html>'
        });
        expect(parseXmlText('<!-- <!DOCTYPE html> --><a><b>x</b></a>', 'comment.xml', log)).toEqual({ b: 'x' });
        expect(parseXmlText('<a><b><![CDATA[<!ENTITY x "y">]]></b><!-- <!ENTITY z "w"> --></a>', 'e', log)).toEqual({
          b: '<!ENTITY x "y">'
        });
        expect(log.warn).not.toHaveBeenCalled();
        // a real declaration next to harmless CDATA/comments is still rejected
        const real = '<!DOCTYPE r [<!ENTITY a "b">]><r><![CDATA[x]]><!-- c --></r>';
        expect(parseXmlText(real, 'real.xml', log)).toBeUndefined();
        expect(parseXmlText('<!-- c --><!DOCTYPE r><r/>', 'real2.xml', log)).toBeUndefined();
        expect(parseXmlText('<!-- unterminated <!DOCTYPE r><r/>', 'real3.xml', log)).toBeUndefined();
        expect(log.warn).toHaveBeenCalledTimes(3);
      });

      it('never expands a custom entity, even when its DOCTYPE hides behind a "<!--" in an attribute value', () => {
        const hidden = '<r a="<!--"><!DOCTYPE r [<!ENTITY a "EXPANDED">]>--><x>&a;</x></r>';
        expect(tagValues(parseXmlText(hidden, 'hidden.xml')!, 'x')).toEqual(['&a;']);
      });

      it('decodes only the five built-in entities', () => {
        const root = parseXmlText('<r><x>a &amp; b &lt;&gt; &quot;&apos; &amp;lt;</x></r>', 't')!;
        expect(tagValues(root, 'x')).toEqual(['a & b <> "\' &lt;']);
      });

      it('parses a file with very many built-in entities', () => {
        const root = parseXmlText(`<r><a>${'&amp;'.repeat(50_001)}</a></r>`, 'big')!;
        expect(tagValues(root, 'a')[0]).toBe('&'.repeat(50_001));
      });

      it('parses an entity-heavy file under the limit', () => {
        const root = parseXmlText(`<r><a>${'&amp;'.repeat(20_000)}</a></r>`, 't')!;
        expect(tagValues(root, 'a')[0]).toBe('&'.repeat(20_000));
      });
    });

    it('isApiName accepts API names only', () => {
      expect(isApiName('ns__Obj__c')).toBe(true);
      expect(isApiName('1abc')).toBe(false);
      expect(isApiName('a b')).toBe(false);
    });

    it('dotPrefix and dashPrefix split names, decoding percent escapes', () => {
      expect(dotPrefix('Account.Tier__c')).toBe('Account');
      expect(dotPrefix('Global')).toBeUndefined();
      expect(dashPrefix('Contact-Contact Layout')).toBe('Contact');
      expect(dashPrefix('Car%5F_c-Layout')).toBe('Car__c');
      expect(dashPrefix('Bad%E0%A4%A-Layout')).toBe('Bad%E0%A4%A');
      expect(dashPrefix('Plain')).toBeUndefined();
    });

    describe('applyRef', () => {
      const apply = (value: string, primary: string | undefined, mode: 'plain' | 'qualified' | 'loose') => {
        const r = recorder();
        applyRef(r, value, primary, mode);
        return r;
      };

      it('ignores empty, $, merge and spaced values', () => {
        for (const v of ['', '  ', '$Label.x', '{!x}', 'a b']) {
          const r = apply(v, 'Account', 'qualified');
          expect(r.objects.size + r.fields.size).toBe(0);
        }
      });

      it('records nothing for separator-only values in every mode', () => {
        for (const mode of ['plain', 'qualified', 'loose'] as const) {
          for (const v of ['.', '..', '$', '.$.']) {
            const r = apply(v, 'Account', mode);
            expect(r.objects.size + r.fields.size).toBe(0);
          }
        }
      });

      it('does not abandon later refs after a separator-only value', () => {
        const r = recorder();
        for (const v of ['.', '..', '', 'Car__c.Price__c']) applyRef(r, v, 'Account', 'qualified');
        expect([...r.objects]).toEqual(['Car__c']);
        expect(fieldsOf(r, 'Car__c')).toEqual(['Price__c']);
      });

      it('plain keeps the last segment of a short path on the primary object', () => {
        expect(fieldsOf(apply('Name', 'Account', 'plain'), 'Account')).toEqual(['Name']);
        expect(fieldsOf(apply('ACCOUNT.NAME', 'Account', 'plain'), 'Account')).toEqual(['NAME']);
        expect(apply('A.B.C', 'Account', 'plain').fields.size).toBe(0);
        expect(apply('Owner__r.Name', 'Account', 'plain').fields.size).toBe(0);
        expect(apply('Name', undefined, 'plain').fields.size).toBe(0);
      });

      it('plain skips cross-object paths and ALL_CAPS list-view tokens', () => {
        expect(apply('Owner.Alias', 'Account', 'plain').fields.size).toBe(0);
        expect(apply('FULL_NAME', 'Account', 'plain').fields.size).toBe(0);
        expect(apply('Record.Industry', 'Account', 'plain').fields.get('Account')).toEqual(new Set(['Industry']));
        expect(fieldsOf(apply('NAME', 'Account', 'plain'), 'Account')).toEqual(['NAME']);
      });

      it('qualified handles bare, Obj.Field and relationship paths', () => {
        expect(fieldsOf(apply('Rating', 'Lead', 'qualified'), 'Lead')).toEqual(['Rating']);
        expect(apply('Rating', undefined, 'qualified').fields.size).toBe(0);
        const dotted = apply('Car__c.Price__c', undefined, 'qualified');
        expect([...dotted.objects]).toEqual(['Car__c']);
        expect(fieldsOf(dotted, 'Car__c')).toEqual(['Price__c']);
        const rel = apply('Car__c.Dealer__r.Name', undefined, 'qualified');
        expect(fieldsOf(rel, 'Car__c')).toEqual(['Dealer__c']);
        expect(fieldsOf(apply('Obj$Rel__r.Name', undefined, 'qualified'), 'Obj')).toEqual(['Rel__c']);
        const deep = apply('Obj.Plain.Name', undefined, 'qualified');
        expect([...deep.objects]).toEqual(['Obj']);
        expect(deep.fields.size).toBe(0);
      });

      it('loose only trusts custom names', () => {
        expect(apply('Name', 'Account', 'loose').fields.size).toBe(0);
        expect(apply('ACCOUNT.NAME', undefined, 'loose').objects.size).toBe(0);
        expect(apply('Car__c.Name', undefined, 'loose').objects.has('Car__c')).toBe(true);
        expect(apply('Account.Tier__c', undefined, 'loose').objects.has('Account')).toBe(true);
        expect(apply('ACCOUNT.TIER__c', undefined, 'loose').objects.size).toBe(0);
      });
    });
  });

  describe('XML extractors', () => {
    it('CustomObject: name plus additional fields', () => {
      const { metadata } = run('CustomObject', 'Car__c', {
        xml: '<searchResultsAdditionalFields>Price__c</searchResultsAdditionalFields>'
      });
      expect([...metadata.objects]).toEqual(['Car__c']);
      expect(fieldsOf(metadata, 'Car__c')).toEqual(['Price__c']);
    });

    it('returns nothing when the xml is missing or empty', () => {
      const { metadata } = run('CustomObject', 'Car__c', {});
      expect(metadata.objects.size).toBe(0);
    });

    it('CustomField: self, lookup target, target field, controlling field, roll-up', () => {
      const { metadata } = run('CustomField', 'Car__c.Owner__c', {
        xml:
          '<referenceTo>Contact</referenceTo><referenceTargetField>Ext__c</referenceTargetField>' +
          '<controllingField>Type__c</controllingField>' +
          '<summarizedField>Part__c.Cost__c</summarizedField><summaryForeignKey>Part__c.Car__c</summaryForeignKey>' +
          '<filterItems><field>Part__c.Kind__c</field></filterItems>'
      });
      expect([...metadata.objects].sort()).toEqual(['Car__c', 'Contact', 'Part__c']);
      expect(fieldsOf(metadata, 'Car__c')).toEqual(['Owner__c', 'Type__c']);
      expect(fieldsOf(metadata, 'Contact')).toEqual(['Ext__c']);
      expect(fieldsOf(metadata, 'Part__c')).toEqual(['Car__c', 'Cost__c', 'Kind__c']);
    });

    it('CustomField with no dot in the name adds no self field', () => {
      const { metadata } = run('CustomField', 'Standalone', { xml: '<referenceTo>Contact</referenceTo>' });
      expect([...metadata.objects]).toEqual(['Contact']);
      expect(metadata.fields.size).toBe(0);
    });

    it.each([
      ['ValidationRule', 'Account.Rule', '<errorDisplayField>Tier__c</errorDisplayField>', 'Tier__c'],
      ['RecordType', 'Account.RT', '<picklist>Rating</picklist>', 'Rating'],
      ['CompactLayout', 'Account.CL', '<fields>Name</fields>', 'Name'],
      ['ListView', 'Account.LV', '<columns>Phone</columns><filters><field>Rating</field></filters>', 'Phone'],
      ['FieldSet', 'Account.FS', '<displayedFields><field>Site</field></displayedFields>', 'Site']
    ])('%s reads the object from the dotted name and its fields', (type, fullName, body, field) => {
      const { metadata } = run(type, fullName, { xml: body });
      expect([...metadata.objects]).toEqual(['Account']);
      expect(fieldsOf(metadata, 'Account')).toContain(field);
    });

    it.each(['BusinessProcess', 'SharingReason'])('%s reads only the object', type => {
      const { metadata } = run(type, 'Car__c.X', { xml: '<description>d</description>' });
      expect([...metadata.objects]).toEqual(['Car__c']);
    });

    it('WebLink reads merge fields of the primary object from the url', () => {
      const { metadata } = run('WebLink', 'Account.Go', {
        xml: '<url>https://x/{!Account.Website}/{!Contact.Email}</url>'
      });
      expect(fieldsOf(metadata, 'Account')).toEqual(['Website']);
      expect(metadata.fields.has('Contact')).toBe(false);
    });

    it('EmailTemplate reads custom-object merge fields only', () => {
      const { metadata } = run('EmailTemplate', 'T', {
        xml: '<subject>{!Car__c.Name__c} {!Account.Name}</subject><description>{{{Car__c.Vin__c}}}</description>'
      });
      expect(fieldsOf(metadata, 'Car__c')).toEqual(['Name__c', 'Vin__c']);
      expect(metadata.fields.has('Account')).toBe(false);
    });

    it('EmailTemplate also reads custom-object merge fields from the html and text body', () => {
      const html = run('EmailTemplate', 'T', { xml: '<htmlValue>Hi {!Car__c.Body__c} {!Account.Name}</htmlValue>' });
      expect(fieldsOf(html.metadata, 'Car__c')).toEqual(['Body__c']);
      const text = run('EmailTemplate', 'T2', {
        xml: '<name>x</name>',
        content: 'Dear {{{Car__c.Owner__c}}} {!Account.Name}'
      });
      expect(fieldsOf(text.metadata, 'Car__c')).toEqual(['Owner__c']);
      expect(text.metadata.fields.has('Account')).toBe(false);
    });

    it('Layout reads object from the name, related entity and fields', () => {
      const { metadata } = run('Layout', 'Contact-Contact Layout', {
        xml: '<relatedSourceEntity>Case</relatedSourceEntity><layoutItems><field>Email</field></layoutItems>'
      });
      expect([...metadata.objects].sort()).toEqual(['Case', 'Contact']);
      expect(fieldsOf(metadata, 'Contact')).toEqual(['Email']);
    });

    it('FlexiPage reads sobjectType, field items, record visibility rules and component properties', () => {
      const { metadata } = run('FlexiPage', 'Page', {
        xml:
          '<sobjectType>Account</sobjectType><fieldItem>Record.Industry</fieldItem>' +
          '<criteria>{!Record.Rating}</criteria>' +
          '<componentInstanceProperties><name>objectApiName</name><value>Contact</value></componentInstanceProperties>' +
          '<componentInstanceProperties><name>entityName</name><value>{!x}</value></componentInstanceProperties>' +
          '<componentInstanceProperties><name>parentFieldApiName</name><value>Case.AccountId</value></componentInstanceProperties>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Case', 'Contact']);
      expect(fieldsOf(metadata, 'Account')).toEqual(['Industry', 'Rating']);
      expect(fieldsOf(metadata, 'Case')).toEqual(['AccountId']);
    });

    it('FlexiPage without sobjectType ignores record rules', () => {
      const { metadata } = run('FlexiPage', 'Page', { xml: '<c>{!Record.Rating}</c>' });
      expect(metadata.fields.size).toBe(0);
    });

    it('QuickAction prefers targetObject, falling back to the dotted name', () => {
      const withTarget = run('QuickAction', 'Case.Log', {
        xml: '<targetObject>Task</targetObject><field>Subject</field><targetParentField>WhatId</targetParentField>'
      }).metadata;
      expect([...withTarget.objects].sort()).toEqual(['Case', 'Task']);
      expect(fieldsOf(withTarget, 'Task')).toEqual(['Subject', 'WhatId']);
      const noTarget = run('QuickAction', 'Case.Log', { xml: '<field>Subject</field>' }).metadata;
      expect([...noTarget.objects]).toEqual(['Case']);
      const global = run('QuickAction', 'GlobalAction', { xml: '<field>Subject</field>' }).metadata;
      expect(global.objects.size).toBe(0);
    });

    it('Workflow reads name, targets and qualified fields', () => {
      const { metadata } = run('Workflow', 'Lead', {
        xml: '<targetObject>Task</targetObject><field>Lead.Rating</field><fields>Name</fields>'
      });
      expect([...metadata.objects].sort()).toEqual(['Lead', 'Task']);
      expect(fieldsOf(metadata, 'Lead')).toEqual(['Name', 'Rating']);
    });

    it('ApprovalProcess reads qualified fields and hierarchy field', () => {
      const { metadata } = run('ApprovalProcess', 'Opportunity.Big', {
        xml: '<field>Opportunity.Amount</field><userHierarchyField>Manager</userHierarchyField>'
      });
      expect(fieldsOf(metadata, 'Opportunity')).toEqual(['Amount', 'Manager']);
    });

    it.each(['AssignmentRules', 'SharingRules'])('%s reads object name and qualified fields', type => {
      const { metadata } = run(type, 'Lead', { xml: '<field>Status</field>' });
      expect(fieldsOf(metadata, 'Lead')).toEqual(['Status']);
    });

    it.each(['EscalationRules', 'AutoResponseRules'])('%s reads only the object from the name', type => {
      const { metadata } = run(type, 'Case', { xml: '<x>1</x>' });
      expect([...metadata.objects]).toEqual(['Case']);
    });

    it('DuplicateRule reads filter items and object mappings', () => {
      const { metadata } = run('DuplicateRule', 'Account.Dupes', {
        xml:
          '<matchRuleSObjectType>Account</matchRuleSObjectType>' +
          '<duplicateRuleFilter><duplicateRuleFilterItems><table>Contact</table><field>Email</field></duplicateRuleFilterItems></duplicateRuleFilter>' +
          '<duplicateRuleMatchRules><objectMapping><inputObject>Lead</inputObject><outputObject>Contact</outputObject>' +
          '<mappingFields><inputField>Company</inputField><outputField>AccountName</outputField></mappingFields></objectMapping></duplicateRuleMatchRules>' +
          '<objectMapping><inputField>Orphan</inputField></objectMapping>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Contact', 'Lead']);
      expect(fieldsOf(metadata, 'Contact')).toEqual(['AccountName', 'Email']);
      expect(fieldsOf(metadata, 'Lead')).toEqual(['Company']);
    });

    it('DuplicateRule skips filter blocks without a table', () => {
      const { metadata } = run('DuplicateRule', 'Account.D', {
        xml: '<duplicateRuleFilterItems><field>Email</field></duplicateRuleFilterItems>'
      });
      expect(metadata.fields.size).toBe(0);
    });

    it('MatchingRules, Territory2Rule, Queue, EntitlementProcess and rule types', () => {
      expect(fieldsOf(run('MatchingRules', 'Lead', { xml: '<fieldName>Email</fieldName>' }).metadata, 'Lead')).toEqual([
        'Email'
      ]);
      expect(
        fieldsOf(
          run('Territory2Rule', 'T', { xml: '<objectType>Account</objectType><field>Account.Industry</field>' })
            .metadata,
          'Account'
        )
      ).toEqual(['Industry']);
      expect([
        ...run('Queue', 'Q', { xml: '<sobjectType>Lead</sobjectType><sobjectType>Case</sobjectType>' }).metadata.objects
      ]).toEqual(['Lead', 'Case']);
      expect(
        fieldsOf(
          run('EntitlementProcess', 'E', {
            xml: '<SObjectType>Case</SObjectType><entryStartDateField>CreatedDate</entryStartDateField>'
          }).metadata,
          'Case'
        )
      ).toEqual(['CreatedDate']);
      for (const type of ['RestrictionRule', 'FieldRestrictionRule']) {
        expect([...run(type, 'R', { xml: '<targetEntity>Case</targetEntity>' }).metadata.objects]).toEqual(['Case']);
      }
      expect(
        fieldsOf(
          run('AnimationRule', 'A', { xml: '<sobjectType>Case</sobjectType><targetField>Status</targetField>' })
            .metadata,
          'Case'
        )
      ).toEqual(['Status']);
    });

    it.each(['Profile', 'PermissionSet', 'MutingPermissionSet'])(
      '%s sends permissions only to the security sink',
      type => {
        const { metadata, security } = run(type, 'P', {
          xml: '<objectPermissions><object>Car__c</object></objectPermissions><fieldPermissions><field>Account.Rating</field></fieldPermissions>'
        });
        expect([...metadata.objects]).toEqual([]);
        expect(fieldsOf(metadata, 'Account')).toEqual([]);
        expect([...security.objects].sort()).toEqual(['Account', 'Car__c']);
        expect(fieldsOf(security, 'Account')).toEqual(['Rating']);
      }
    );

    it('Report reads loose fields and custom objects from the report type', () => {
      const { metadata } = run('Report', 'R', {
        xml: '<columns><field>Car__c.Price__c</field></columns><reportType>CustomEntity$Part__c</reportType>'
      });
      expect([...metadata.objects].sort()).toEqual(['Car__c', 'Part__c']);
      expect(fieldsOf(metadata, 'Car__c')).toEqual(['Price__c']);
    });

    it.each([
      ['Opportunity', []],
      ['Cars_with_Parts__c', []],
      ['CustomEntity$Car__c', ['Car__c']],
      ['CustomEntityCustomEntity$Car__c$Part__c', ['Car__c', 'Part__c']],
      ['AccountCustomEntity$ns__Car__c', ['ns__Car__c']],
      ['CustomEntity$Ext__x', ['Ext__x']]
    ])('Report type %s -> %j', (rt, expected) => {
      const { metadata } = run('Report', 'R', { xml: `<reportType>${rt}</reportType>` });
      expect([...metadata.objects].sort()).toEqual([...expected].sort());
    });

    it('ReportType reads base object and columns', () => {
      const { metadata } = run('ReportType', 'RT', {
        xml:
          '<baseObject>Account</baseObject>' +
          '<sections><columns><table>Account</table><field>Name</field></columns><columns><field>Orphan</field></columns>' +
          '<columns><table>Contact$Rel</table></columns></sections>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Contact']);
      expect(fieldsOf(metadata, 'Account')).toEqual(['Name']);
    });

    it('Dashboard and AnalyticSnapshot', () => {
      const dash = run('Dashboard', 'D', { xml: '<column>Car__c.Price__c</column><fieldName>Name</fieldName>' });
      expect(fieldsOf(dash.metadata, 'Car__c')).toEqual(['Price__c']);
      const snap = run('AnalyticSnapshot', 'S', {
        xml: '<targetObject>Car__c</targetObject><targetField>Price__c</targetField>'
      });
      expect(fieldsOf(snap.metadata, 'Car__c')).toEqual(['Price__c']);
    });

    it('CustomApplication reads object tabs, skipping others', () => {
      const { metadata } = run('CustomApplication', 'App', {
        xml:
          '<pageOrSobjectType>Lead</pageOrSobjectType><tabs>standard-Account</tabs><tabs>Car__c</tabs>' +
          '<tabs>standard-home</tabs><tabs>standard-report</tabs><tabs>standard-File</tabs>' +
          '<tabs>standard-CollaborationGroup</tabs><tabs>MyVfTab</tabs>'
      });
      expect([...metadata.objects].sort()).toEqual(['Car__c', 'Lead']);
    });

    it('CustomApplication records nothing for standard-* tabs only', () => {
      const { metadata } = run('CustomApplication', 'App', {
        xml: '<tabs>standard-home</tabs><tabs>standard-report</tabs><tabs>standard-File</tabs><tabs>standard-Account</tabs>'
      });
      expect(metadata.objects.size).toBe(0);
    });

    it('one throwing ref does not abandon the rest of the component', () => {
      const metadata = recorder();
      let calls = 0;
      const sink: Recorder = {
        ...metadata,
        field: (o, f) => {
          if (calls++ === 0) throw new Error('boom');
          metadata.field(o, f);
        }
      };
      const warn = jest.fn();
      const ctx = {
        component: {
          xml: file(
            'meta.xml',
            wrap(
              '<entityName>Lead</entityName><fieldName>Bad</fieldName><fieldName>Good</fieldName><fieldName>Also</fieldName>'
            )
          )
        },
        fullName: 'P',
        metadata: sink,
        code: recorder(),
        security: recorder(),
        read,
        logger: { warn }
      } as unknown as ExtractContext;
      EXTRACTORS.PathAssistant(ctx);
      expect(fieldsOf(metadata, 'Lead')).toEqual(['Also', 'Good']);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('CustomTab only counts custom object tabs', () => {
      expect([...run('CustomTab', 'Car__c', { xml: '<customObject>true</customObject>' }).metadata.objects]).toEqual([
        'Car__c'
      ]);
      expect(run('CustomTab', 'Car__c', { xml: '<customObject>false</customObject>' }).metadata.objects.size).toBe(0);
    });

    it('PathAssistant, DataCategoryGroup, CustomObjectTranslation', () => {
      const path = run('PathAssistant', 'P', {
        xml: '<entityName>Lead</entityName><fieldName>Status</fieldName>'
      });
      expect(fieldsOf(path.metadata, 'Lead')).toEqual(['Status']);
      expect([...run('DataCategoryGroup', 'G', { xml: '<object>Case</object>' }).metadata.objects]).toEqual(['Case']);
      expect([...run('CustomObjectTranslation', 'Car__c-de', { xml: '<label>x</label>' }).metadata.objects]).toEqual([
        'Car__c'
      ]);
    });

    it('PlatformEventChannelMember maps change events to objects', () => {
      const { metadata } = run('PlatformEventChannelMember', 'M', {
        xml:
          '<selectedEntity>Car__ChangeEvent</selectedEntity><selectedEntity>AccountChangeEvent</selectedEntity>' +
          '<selectedEntity>Other__e</selectedEntity>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Car__c']);
    });

    it('PlatformEventChannelMember matches ChangeEvent suffixes case-insensitively', () => {
      const { metadata } = run('PlatformEventChannelMember', 'M', {
        xml: '<selectedEntity>Car__CHANGEEVENT</selectedEntity><selectedEntity>Accountchangeevent</selectedEntity>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Car__c']);
    });

    it('CustomApplication keeps mixed-case custom tabs', () => {
      const { metadata } = run('CustomApplication', 'App', { xml: '<tabs>Foo__C</tabs><tabs>standard-home</tabs>' });
      expect([...metadata.objects]).toEqual(['Foo__C']);
    });

    it('BriefcaseDefinition reads rules, skipping ones without a target', () => {
      const { metadata } = run('BriefcaseDefinition', 'B', {
        xml:
          '<briefcaseRules><targetEntity>Account</targetEntity><targetEntityField>Name</targetEntityField></briefcaseRules>' +
          '<briefcaseRules><targetEntityField>Orphan</targetEntityField></briefcaseRules>'
      });
      expect([...metadata.objects]).toEqual(['Account']);
      expect(fieldsOf(metadata, 'Account')).toEqual(['Name']);
    });

    it('TimelineObjectDefinition and ActionPlanTemplate and ServiceChannel', () => {
      expect([
        ...run('TimelineObjectDefinition', 'T', { xml: '<baseObject>Case</baseObject>' }).metadata.objects
      ]).toEqual(['Case']);
      expect([
        ...run('ActionPlanTemplate', 'T', { xml: '<targetEntityType>Lead</targetEntityType>' }).metadata.objects
      ]).toEqual(['Lead']);
      const sc = run('ServiceChannel', 'S', {
        xml: '<relatedEntityType>Case</relatedEntityType><secondaryRoutingPriorityField>Priority</secondaryRoutingPriorityField>'
      });
      expect(fieldsOf(sc.metadata, 'Case')).toEqual(['Priority']);
    });

    it('UIObjectRelationConfig pairs related and indirect objects with their fields', () => {
      const { metadata } = run('UIObjectRelationConfig', 'U', {
        xml:
          '<contextObject>Account</contextObject><relatedObject>Contact</relatedObject>' +
          '<directRelationshipField>AccountId</directRelationshipField>' +
          '<indirectRelationshipObject>AccountContactRelation</indirectRelationshipObject>' +
          '<indirectObjectContextField>AccountId</indirectObjectContextField>' +
          '<indirectObjectRelatedField>ContactId</indirectObjectRelatedField>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'AccountContactRelation', 'Contact']);
      expect(fieldsOf(metadata, 'Contact')).toEqual(['AccountId']);
      expect(fieldsOf(metadata, 'AccountContactRelation')).toEqual(['AccountId', 'ContactId']);
    });

    it('UIObjectRelationConfig without related or indirect objects adds no fields', () => {
      const { metadata } = run('UIObjectRelationConfig', 'U', {
        xml: '<directRelationshipField>AccountId</directRelationshipField><indirectObjectContextField>X</indirectObjectContextField>'
      });
      expect(metadata.fields.size).toBe(0);
    });

    it('DecisionTable uses the source object as default for parameter blocks', () => {
      const { metadata } = run('DecisionTable', 'D', {
        xml:
          '<sourceObject>Account</sourceObject><sourceFieldName>Name</sourceFieldName>' +
          '<decisionTableParameters><fieldName>Rating</fieldName></decisionTableParameters>' +
          '<decisionTableParameters><domainObject>Contact</domainObject><fieldName>Email</fieldName></decisionTableParameters>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Contact']);
      expect(fieldsOf(metadata, 'Account')).toEqual(['Name', 'Rating']);
      expect(fieldsOf(metadata, 'Contact')).toEqual(['Email']);
    });

    it('DecisionTable parameter blocks without any object are skipped', () => {
      const { metadata } = run('DecisionTable', 'D', {
        xml: '<decisionTableParameters><fieldName>Rating</fieldName></decisionTableParameters>'
      });
      expect(metadata.objects.size).toBe(0);
    });

    it('GenAiPromptTemplate reads related entity, field and SOBJECT inputs', () => {
      const { metadata } = run('GenAiPromptTemplate', 'G', {
        xml:
          '<relatedEntity>Account</relatedEntity><relatedField>Description</relatedField>' +
          '<value>SOBJECT://Contact/Email</value><value>SOBJECT://Case</value>'
      });
      expect([...metadata.objects].sort()).toEqual(['Account', 'Case', 'Contact']);
      expect(fieldsOf(metadata, 'Account')).toEqual(['Description']);
      expect(fieldsOf(metadata, 'Contact')).toEqual(['Email']);
    });
  });

  describe('XML scoping (parser)', () => {
    it('ignores commented-out tags and reads CDATA and attributes', () => {
      const { metadata } = run('Layout', 'Contact-L', {
        xml: '<!-- <layoutItems><field>Hidden</field></layoutItems> --><layoutItems xml:lang="en"><field><![CDATA[Email]]></field></layoutItems><layoutItems/>'
      });
      expect(fieldsOf(metadata, 'Contact')).toEqual(['Email']);
    });

    it('pairs object and fields inside each parent, not across nested same-name tags', () => {
      const { metadata } = run('DuplicateRule', 'Account.D', {
        xml:
          '<duplicateRuleFilterItems><table>Contact</table><field>Email</field>' +
          '<nested><duplicateRuleFilterItems><table>Lead</table><field>Phone</field></duplicateRuleFilterItems></nested>' +
          '</duplicateRuleFilterItems>'
      });
      expect(fieldsOf(metadata, 'Contact')).toEqual(['Email']);
      expect(fieldsOf(metadata, 'Lead')).toEqual(['Phone']);
    });

    it('FlexiPage finds {!Record.X} in CDATA and nested property pairs', () => {
      const { metadata } = run('FlexiPage', 'P', {
        xml:
          '<sobjectType>Account</sobjectType><rule><![CDATA[{!Record.Tier__c}]]></rule>' +
          '<componentInstanceProperties><name>objectApiName</name><value>Case</value></componentInstanceProperties>' +
          '<componentInstanceProperties><name>other</name><value>Ignored</value></componentInstanceProperties>' +
          '<componentInstanceProperties><name>entityName</name></componentInstanceProperties>'
      });
      expect(fieldsOf(metadata, 'Account')).toEqual(['Tier__c']);
      expect([...metadata.objects].sort()).toEqual(['Account', 'Case']);
    });

    it('GenAiPromptTemplate finds SOBJECT refs inside any value', () => {
      const { metadata } = run('GenAiPromptTemplate', 'G', {
        xml: '<templateVersions><inputs><definition>SOBJECT://Car__c/Vin__c</definition></inputs></templateVersions>'
      });
      expect(fieldsOf(metadata, 'Car__c')).toEqual(['Vin__c']);
    });

    it('malformed XML is logged and skipped, not partially processed', () => {
      const logger = { warn: jest.fn() } as unknown as ILogger;
      const metadata = recorder();
      const code = recorder();
      const component = { xml: file('bad.xml', '<Root><field>Name</field><oops></Root>'), walkContent: () => [] };
      EXTRACTORS.Layout({
        component,
        fullName: 'Contact-L',
        metadata,
        code,
        read,
        logger
      } as unknown as ExtractContext);
      expect(metadata.objects.size).toBe(0);
      expect(metadata.fields.size).toBe(0);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('Apex', () => {
    const apex = (source: string): Recorder => {
      const r = recorder();
      scanApex(source, r);
      return r;
    };

    it('skips @IsTest classes entirely, in any case and form', () => {
      const body = 'List<Account> a = [SELECT Name FROM Account]; new Ghost__c(Foo__c = 1);';
      for (const head of [
        '@IsTest public class T {',
        '@isTest(SeeAllData=true) public class T {',
        '@ISTEST\nprivate class T {',
        'public class T { @IsTest static void m() {',
        'public class T { static testMethod void m() {'
      ]) {
        const r = apex(`${head} ${body} }${head.endsWith('{') && !head.startsWith('@') ? ' }' : ''}`);
        expect([...r.objects]).toEqual([]);
        expect(r.fields.size).toBe(0);
      }
    });

    it('keeps a non-test class that has an @IsTest inner class or method, skipping only the test members', () => {
      const outer = apex(
        'public class C { void m() { List<Account> a = [SELECT Name FROM Account]; }' +
          ' @IsTest static void t() { List<Lead> l = [SELECT Email FROM Lead]; }' +
          ' @IsTest class Inner { void x() { List<Case> c = [SELECT Origin FROM Case]; } }' +
          ' void n() { List<Contact> k = [SELECT Phone FROM Contact]; } }'
      );
      expect([...outer.objects].sort()).toEqual(['Account', 'Contact']);
    });

    it('still counts a non-test class', () => {
      expect([
        ...apex('public class C { void m() { List<Account> a = [SELECT Name FROM Account]; } }').objects
      ]).toEqual(['Account']);
    });

    it('does not end a SOQL match at "]" inside a literal or an index', () => {
      const r = apex(
        "public class C { void m() { x = [SELECT Name, Rating__c FROM Lead__c WHERE Name = ']' AND Id = :ids[0]]; } }"
      );
      expect([...r.objects]).toEqual(['Lead__c']);
      expect(fieldsOf(r, 'Lead__c')).toEqual(['Name', 'Rating__c']);
    });

    it('reads SOSL RETURNING objects and fields, case-insensitive', () => {
      const r = apex(
        "x = [find 'acme' in all fields returning account(Name, Id), Ghost__c(Size__c WHERE Size__c > 1), Contact];"
      );
      expect([...r.objects].sort()).toEqual(['Contact', 'Ghost__c', 'account'].sort());
      expect(fieldsOf(r, 'account')).toEqual(['Name']);
      expect(fieldsOf(r, 'Ghost__c')).toEqual(['Size__c']);
    });

    it('finishes on adversarial bracket input and finds nothing in it', () => {
      // Quadratic scanning would not finish on these sizes (no wall-clock limit: it would hang, not flake).
      for (const input of [
        '[SELECT '.repeat(20000),
        '[FIND ' + "'".repeat(30000),
        '[FIND x RETURNING ' + 'A('.repeat(20000)
      ]) {
        expect(apex(input).objects.size).toBe(0);
      }
    });

    it('reads trigger objects', () => {
      expect([...apex('trigger T on Ghost__c (before insert) {}').objects]).toEqual(['Ghost__c']);
    });

    it('reads SOQL select lists, ignoring subqueries, Id and non-plain tokens', () => {
      const r = apex(
        'List<Account> a = [SELECT Id, Name, Owner.Name, (SELECT Id, LastName FROM Contacts), Rating FROM Account WHERE Id = :x];'
      );
      expect([...r.objects]).toEqual(['Account']);
      expect(fieldsOf(r, 'Account')).toEqual(['Name', 'Rating']);
    });

    it('skips bracketed queries it cannot parse', () => {
      expect(apex('x = [SELECT Id];').objects.size).toBe(0);
    });

    it('reads sObject constructor assignments', () => {
      const r = apex("insert new Lead(LastName = 'x', Company = f(1), Flag = a == b);");
      expect(fieldsOf(r, 'Lead')).toEqual(['Company', 'Flag', 'LastName']);
    });

    it('reads a standard-object constructor on its own', () => {
      const r = apex("insert new Opportunity(StageName = 'x');");
      expect(fieldsOf(r, 'Opportunity')).toEqual(['StageName']);
    });

    it('does not treat a class, interface or enum declared in the file as an sObject', () => {
      const r = apex(
        'public class C { class Foo {} void m() { Foo f = new Foo(bar = 1); Baz b = new baz(qux = 1); } enum Baz {} }'
      );
      expect(r.objects.has('Foo')).toBe(false);
      expect(r.fields.has('Foo')).toBe(false);
      expect(r.fields.has('baz')).toBe(false);
    });

    it('does not register a local variable as an object for .SObjectType', () => {
      const r = apex('Account acc = new Account(); x = acc.SObjectType; y = Contact.SObjectType;');
      expect([...r.objects]).toEqual(['Contact']);
    });

    it('skips .SObjectType on parameters, loop variables and any-case names', () => {
      const r = apex(
        'void f(Account p, List<Case> cs) { for (Lead ld : ls) { a = ld.SObjectType; b = P.SObjectType; c = cs.SObjectType; } y = Contact.SObjectType; }'
      );
      expect([...r.objects]).toEqual(['Contact']);
    });

    it('reads SObjectType tokens and schema describes', () => {
      const r = apex(
        'a = Account.SObjectType; b = Schema.SObjectType.Case.fields.Status; c = Schema.SObjectType.Lead; d = Schema.SObjectType;'
      );
      expect([...r.objects].sort()).toEqual(['Account', 'Case', 'Lead']);
      expect(fieldsOf(r, 'Case')).toEqual(['Status']);
    });

    it('SObjectType forms: case-insensitive, no describe-method false positives', () => {
      const names = (src: string): string[] => [...apex(src).objects].sort();
      expect(names('x = Schema.SObjectType.Account;')).toEqual(['Account']);
      const f = apex('x = SObjectType.Account.Fields.Name;');
      expect([...f.objects]).toEqual(['Account']);
      expect(names('x = Account.SObjectType.getDescribe();')).toEqual(['Account']);
      expect(names('x = Account.sObjectType.newSObject();')).toEqual(['Account']);
      expect(names('x = Contact.SObjectType;')).toEqual(['Contact']);
      expect(names('x = schema.sobjecttype.lead;')).toEqual(['lead']);
      expect(names('x = mySchema.SObjectType.Foo;')).not.toContain('Foo');
      expect(names('x = x.SObjectType.Account;')).not.toContain('Account');
    });

    it('reads written-out custom fields', () => {
      expect(fieldsOf(apex('x = Car__c.Price__c;'), 'Car__c')).toEqual(['Price__c']);
    });

    describe('comment and literal masking', () => {
      it('ignores commented-out SOQL and constructors', () => {
        const r = apex('// [SELECT Name FROM Gone__c]\n// new Ghost__c(Foo__c = 1);\nInteger x = 1;');
        expect([...r.objects]).toEqual([]);
        expect(r.fields.size).toBe(0);
      });

      it('ignores block comments across lines', () => {
        const r = apex('/* a\n [SELECT Name FROM Gone__c]\n new Ghost__c(Foo__c = 1); */\nInteger x = 1;');
        expect([...r.objects]).toEqual([]);
      });

      it('does not make field usage from a literal such as a=b', () => {
        const r = apex("String s = 'a=b'; Foo__c f = new Foo__c(Real__c = 1, Note__c = 'x=y');");
        expect(fieldsOf(r, 'Foo__c').sort()).toEqual(['Note__c', 'Real__c']);
        expect(r.fields.has('a')).toBe(false);
      });

      it('does not treat // inside a string as a comment', () => {
        const r = apex("String u = 'http://x'; List<Account> a = [SELECT Name FROM Account];");
        expect([...r.objects]).toEqual(['Account']);
      });

      it('does not treat a quote inside a comment as a literal start', () => {
        const r = apex("// it's here\nList<Account> a = [SELECT Name FROM Account WHERE Name = 'x'];");
        expect([...r.objects]).toEqual(['Account']);
      });

      it('still counts dynamic Database.query and SOSL literals', () => {
        expect([...apex("Database.query('SELECT Id FROM Dyn__c');").objects]).toEqual(['Dyn__c']);
        expect([...apex("Database.countQuery( 'select count() from Cnt__c' );").objects]).toEqual(['Cnt__c']);
        expect([...apex("String q = 'SELECT Name FROM Lit__c'; run(q);").objects]).toEqual(['Lit__c']);
        expect([...apex("Search.query('FIND \\'x\\' RETURNING Srch__c(Name__c)');").objects]).toEqual(['Srch__c']);
      });

      it('keeps the first field of dynamic SOQL (SELECT is not a field)', () => {
        const q = apex("Database.query('SELECT Foo__c, Name FROM Account');");
        expect(fieldsOf(q, 'Account')).toEqual(['Foo__c', 'Name']);
        const lower = apex("String q = 'select Bar__c from Account'; Database.query(q);");
        expect(fieldsOf(lower, 'Account')).toEqual(['Bar__c']);
        const spaced = apex("Database.query('  SELECT   Baz__c FROM Account');");
        expect(fieldsOf(spaced, 'Account')).toEqual(['Baz__c']);
      });

      it('does not skip a file when @IsTest only appears in a comment or literal', () => {
        const r = apex(
          "// @IsTest\n/* testMethod */ String s = '@IsTest'; List<Account> a = [SELECT Name FROM Account];"
        );
        expect([...r.objects]).toEqual(['Account']);
      });

      it('finishes on adversarial input and finds nothing in it', () => {
        // Super-linear scanning would not finish on these sizes (no wall-clock limit: it would hang, not flake).
        for (const input of [
          "'".repeat(200_000),
          '/*'.repeat(100_000),
          '[SELECT '.repeat(20_000),
          "'\\".repeat(100_000)
        ]) {
          expect(apex(input).objects.size).toBe(0);
        }
      });
    });

    it('ApexClass and ApexTrigger extractors read the content file', () => {
      const cls = run('ApexClass', 'C', { content: 'x = Car__c.Price__c;' });
      expect(fieldsOf(cls.code, 'Car__c')).toEqual(['Price__c']);
      const trg = run('ApexTrigger', 'T', { content: 'trigger T on Car__c (before insert) {}' });
      expect([...trg.code.objects]).toEqual(['Car__c']);
    });
  });

  describe('Flow', () => {
    const flow = (body: string): Recorder => {
      const r = recorder();
      scanFlow(wrap(body), r);
      return r;
    };

    it('reads record elements, skipping ones without an object and non-plain fields', () => {
      const r = flow(
        '<recordLookups><object>Account</object><queriedFields>Name</queriedFields><queriedFields>Owner.Name</queriedFields><sortField>Rating</sortField></recordLookups>' +
          '<recordCreates><inputAssignments><field>Phone</field></inputAssignments></recordCreates>' +
          '<recordUpdates><object>Lead</object><filters><field>Status</field></filters></recordUpdates>'
      );
      expect([...r.objects].sort()).toEqual(['Account', 'Lead']);
      expect(fieldsOf(r, 'Account')).toEqual(['Name', 'Rating']);
      expect(fieldsOf(r, 'Lead')).toEqual(['Status']);
    });

    it('reads SObject variables only', () => {
      const r = flow(
        '<variables><dataType>SObject</dataType><objectType>Opportunity</objectType></variables>' +
          '<variables><dataType>String</dataType><objectType>Ignored</objectType></variables>'
      );
      expect([...r.objects]).toEqual(['Opportunity']);
    });

    it('reads dynamic choice sets with picklistObject or object', () => {
      const r = flow(
        '<dynamicChoiceSets><picklistObject>Lead</picklistObject><picklistField>Status</picklistField></dynamicChoiceSets>' +
          '<dynamicChoiceSets><object>Case</object><picklistField>a.b</picklistField></dynamicChoiceSets>' +
          '<dynamicChoiceSets><name>none</name></dynamicChoiceSets>'
      );
      expect([...r.objects].sort()).toEqual(['Case', 'Lead']);
      expect(fieldsOf(r, 'Lead')).toEqual(['Status']);
      expect(r.fields.has('Case')).toBe(false);
    });

    it('reads $Record fields on a record-triggered start, not relationship paths', () => {
      const r = flow(
        '<start><object>Account</object></start><decisions><left>$Record.Rating</left><x>$Record.Owner.Name</x></decisions>'
      );
      expect([...r.objects]).toEqual(['Account']);
      expect(fieldsOf(r, 'Account')).toEqual(['Rating']);
    });

    it('ignores $Record fields when the start has no object', () => {
      const r = flow('<start><triggerType>None</triggerType></start><x>$Record.Rating</x>');
      expect(r.objects.size).toBe(0);
    });

    it('reads fields from their proper parents, including nested filters and assignments', () => {
      const r = flow(
        '<recordCreates><object>Contact</object><inputAssignments><field>LastName</field><value><elementReference>x</elementReference></value></inputAssignments></recordCreates>' +
          '<recordUpdates><object>Lead</object><filters><field>Status</field><operator>EqualTo</operator></filters>' +
          '<inputAssignments><field>Rating</field></inputAssignments></recordUpdates>' +
          '<recordDeletes><object>Case</object><filters><field>Origin</field></filters></recordDeletes>' +
          '<recordLookups><object>Account</object><outputAssignments><field>Site</field></outputAssignments></recordLookups>' +
          '<assignments><assignmentItems><assignToReference>v</assignToReference><field>NotARecordField</field></assignmentItems></assignments>'
      );
      expect(fieldsOf(r, 'Contact')).toEqual(['LastName']);
      expect(fieldsOf(r, 'Lead')).toEqual(['Rating', 'Status']);
      expect(fieldsOf(r, 'Case')).toEqual(['Origin']);
      expect(fieldsOf(r, 'Account')).toEqual(['Site']);
      expect(r.objects.has('NotARecordField')).toBe(false);
    });

    it('ignores commented-out elements and handles CDATA and self-closing tags', () => {
      const r = flow(
        '<!-- <recordLookups><object>Hidden</object></recordLookups> -->' +
          '<recordLookups><object><![CDATA[Account]]></object><queriedFields/><queriedFields>Name</queriedFields></recordLookups>' +
          '<start><object>Lead</object></start><formula><![CDATA[$Record.Status]]></formula>'
      );
      expect([...r.objects].sort()).toEqual(['Account', 'Lead']);
      expect(fieldsOf(r, 'Account')).toEqual(['Name']);
      expect(fieldsOf(r, 'Lead')).toEqual(['Status']);
    });

    it('logs and skips malformed flow xml', () => {
      const logger = { warn: jest.fn() } as unknown as ILogger;
      const r = recorder();
      scanFlow('<Flow><recordLookups><object>Account</object></Flow>', r, logger, 'f.flow');
      expect(r.objects.size).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('f.flow'));
      scanFlow('<Flow><oops></Flow>', r);
      expect(r.objects.size).toBe(0);
    });

    it('Flow extractor reads the xml file', () => {
      const { code } = run('Flow', 'F', { xml: '<recordLookups><object>Account</object></recordLookups>' });
      expect([...code.objects]).toEqual(['Account']);
    });
  });

  describe('markup', () => {
    it('Visualforce: standard controller and merge fields; pages without one yield nothing', () => {
      const vf = run('ApexPage', 'P', {
        content: '<apex:page standardController="Contact">{!Contact.Title} {!contact.Email} {!Account.Name}</apex:page>'
      });
      expect([...vf.code.objects]).toEqual(['Contact']);
      expect(fieldsOf(vf.code, 'Contact')).toEqual(['Email', 'Title']);
      expect(run('ApexPage', 'P', { content: '<apex:page controller="X"/>' }).code.objects.size).toBe(0);
      const comp = run('ApexComponent', 'C', { content: '<apex:component standardController="Case"/>' });
      expect([...comp.code.objects]).toEqual(['Case']);
    });

    it('LWC: object tags, schema imports in js and ts, forms in html', () => {
      const js = file(
        'a.js',
        "import N from '@salesforce/schema/Account.Name';\nimport O from '@salesforce/schema/Contact';"
      );
      const ts = file('b.ts', "import N from '@salesforce/schema/Lead.Status';");
      const html = file(
        'c.html',
        '<template><lightning-record-form object-api-name="Case" fields="Subject, Status"></lightning-record-form>' +
          '<lightning-input-field field-name="Origin"></lightning-input-field>' +
          '<lightning-output-field field-name="{dyn}"></lightning-output-field></template>'
      );
      const css = file('d.css', 'x {}');
      const { metadata, code } = run('LightningComponentBundle', 'lwc', {
        xml: '<targetConfigs><targetConfig><object>Opportunity</object></targetConfig></targetConfigs>',
        walk: [js, ts, html, css]
      });
      expect([...metadata.objects].sort()).toEqual(['Contact', 'Opportunity']);
      expect(fieldsOf(metadata, 'Account')).toEqual(['Name']);
      expect(fieldsOf(metadata, 'Lead')).toEqual(['Status']);
      expect([...code.objects]).toEqual(['Case']);
      expect(fieldsOf(code, 'Case')).toEqual(['Origin', 'Status', 'Subject']);
    });

    it('forms: dynamic or missing object names are skipped; field elements need exactly one literal form', () => {
      const html = file(
        'e.html',
        '<template><lightning-record-edit-form object-api-name={obj}></lightning-record-edit-form>' +
          '<lightning-record-edit-form></lightning-record-edit-form>' +
          '<lightning-input-field field-name="A"></lightning-input-field></template>'
      );
      const two = file(
        'f.html',
        '<template><lightning-record-form object-api-name="Case" fields="Subject"></lightning-record-form>' +
          '<lightning-record-view-form object-api-name="Lead"></lightning-record-view-form>' +
          '<lightning-input-field field-name="A"></lightning-input-field></template>'
      );
      const r1 = run('LightningComponentBundle', 'x', { walk: [html] });
      expect(r1.code.objects.size).toBe(0);
      const r2 = run('LightningComponentBundle', 'x', { walk: [two] });
      expect([...r2.code.objects].sort()).toEqual(['Case', 'Lead']);
      expect(fieldsOf(r2.code, 'Case')).toEqual(['Subject']);
      expect(r2.code.fields.has('Lead')).toBe(false);
    });

    it('Aura: attribute types, design objects and forms; other files are skipped', () => {
      const cmp = file(
        'g.cmp',
        '<aura:component><aura:attribute name="c" type="Car__c"/><aura:attribute name="s" type="String"/>' +
          '<force:recordEdit sObjectName="Case" fields="Subject"/></aura:component>'
      );
      const design = file('h.design', '<design:component><sfdc:object>Lead</sfdc:object></design:component>');
      const empty = file('i.cmp', '');
      const js = file('j.js', "Car__c.Ignored__c = 'x'");
      const { code } = run('AuraDefinitionBundle', 'aura', { walk: [cmp, design, empty, js] });
      expect([...code.objects].sort()).toEqual(['Car__c', 'Case', 'Lead']);
      expect(fieldsOf(code, 'Case')).toEqual(['Subject']);
    });
  });

  describe('splitSelect', () => {
    it('plain list, whitespace, newlines, case', () => {
      expect(splitSelect('  Name ,\n  Industry\n, Rating  ')).toEqual(['Name', 'Industry', 'Rating']);
      expect(splitSelect('')).toEqual([]);
    });
    it('drops aliases and unwraps single-arg functions', () => {
      expect(splitSelect('Name n, COUNT(Id) cnt, toLabel(Status), FORMAT(Amount) amt, MAX(CloseDate)')).toEqual([
        'Name',
        'Id',
        'Status',
        'Amount',
        'CloseDate'
      ]);
      expect(splitSelect('convertCurrency(Amount), convertTimezone(CreatedDate)')).toEqual(['Amount', 'CreatedDate']);
    });
    it('ignores COUNT(), multi-arg functions, FIELDS(), paths and TYPEOF', () => {
      expect(splitSelect('COUNT(), fn(a, b), Name')).toEqual(['Name']);
      expect(splitSelect('FIELDS(ALL)')).toEqual([]);
      expect(splitSelect('Owner.Name, Name')).toEqual(['Name']);
      expect(splitSelect('TYPEOF What WHEN Account THEN Phone ELSE Name END, Rating')).toEqual(['Rating']);
    });
    it('removes subqueries, including nested and with inner functions', () => {
      expect(stripSubqueries('A, (SELECT Id FROM Contacts), B')).toBe('A, , B');
      expect(splitSelect('Name, (SELECT Id, COUNT(Id) c FROM Contacts), Rating')).toEqual(['Name', 'Rating']);
      expect(splitSelect('Name, (SELECT Id, (SELECT Id FROM Notes) FROM Contacts), Rating')).toEqual([
        'Name',
        'Rating'
      ]);
    });
    it('unbalanced parens do not throw or hang', () => {
      expect(() => splitSelect('Name, (SELECT Id FROM Contacts')).not.toThrow();
      expect(() => splitSelect('Name), toLabel(Status')).not.toThrow();
      expect(splitSelect('Name, (SELECT Id FROM Contacts')).toEqual(['Name']);
    });
    it('is used by scanApex', () => {
      const r = recorder();
      scanApex('[SELECT toLabel(Status), COUNT(Id) cnt, Name n FROM Case]', r);
      expect(fieldsOf(r, 'Case')).toEqual(['Name', 'Status']);
    });
    it('detects a subquery with lots of whitespace after the paren', () => {
      const r = recorder();
      scanApex(`[SELECT Name, (${' '.repeat(45)}SELECT Id FROM Contacts) FROM Account]`, r);
      expect([...r.objects]).toEqual(['Account']);
      expect(fieldsOf(r, 'Account')).toEqual(['Name']);
    });
    it('finishes on a long run of whitespace without reading an object', () => {
      const r = recorder();
      // Catastrophic backtracking would not finish (no wall-clock limit: it would hang, not flake).
      scanApex('[SELECT' + ' '.repeat(100000) + ']', r);
      expect(r.objects.size).toBe(0);
    });
    it('ignores parens inside string literals when stripping subqueries', () => {
      const r = recorder();
      scanApex("[SELECT Name, (SELECT Id FROM Contacts WHERE LastName = '(') FROM Account]", r);
      expect([...r.objects]).toEqual(['Account']);
      expect(fieldsOf(r, 'Account')).toEqual(['Name']);
    });
    it('handles escaped quotes inside literals', () => {
      expect(stripSubqueries("A, (SELECT Id FROM C WHERE N = 'it\\'s )') , B")).toBe('A,  , B');
    });
    it('brackets inside the query (an index) no longer end the match', () => {
      const r = recorder();
      scanApex('[SELECT Name FROM Account WHERE Id IN :ids[0]]', r);
      expect([...r.objects]).toEqual(['Account']);
    });
  });

  describe('markup attributes and flow/report edge cases', () => {
    const html = (markup: string): Recorder =>
      run('LightningComponentBundle', 'lwc', { walk: [file('x.html', markup)] }).code;

    it('single quotes, aura names, and lookbehind', () => {
      const a = html(
        "<template><lightning-record-form object-api-name='Account' fields='Name'></lightning-record-form></template>"
      );
      expect([...a.objects]).toEqual(['Account']);
      expect(fieldsOf(a, 'Account')).toEqual(['Name']);
      const bad = html(
        '<template><lightning-record-form object-api-name="Case" data-fields="Bad" fields={f}></lightning-record-form></template>'
      );
      expect(bad.fields.size).toBe(0);
      expect([
        ...html('<template><lightning-record-form data-object-api-name="Case"></lightning-record-form></template>')
          .objects
      ]).toEqual([]);
      expect(
        html("<template><lightning-record-form object-api-name='{x}'></lightning-record-form></template>").objects.size
      ).toBe(0);
      expect(
        html('<template><lightning-record-form object-api-name="{x}"></lightning-record-form></template>').objects.size
      ).toBe(0);
    });
    it('Aura objectApiName single quoted', () => {
      const cmp = file('g.cmp', "<aura:component><force:recordEdit objectApiName='Account'/></aura:component>");
      const { code } = run('AuraDefinitionBundle', 'aura', { walk: [cmp] });
      expect([...code.objects]).toEqual(['Account']);
    });
    it('VF single and double quoted standardController', () => {
      expect([
        ...run('ApexPage', 'P', { content: "<apex:page standardController='Account'>{!Account.Name}</apex:page>" }).code
          .objects
      ]).toEqual(['Account']);
      expect([...run('ApexPage', 'P', { content: '<apex:page standardController="Account"/>' }).code.objects]).toEqual([
        'Account'
      ]);
    });
    it('Flow start filters and $Record__Prior', () => {
      const r = recorder();
      scanFlow(
        '<Flow><start><object>Case</object><filters><field>Origin</field></filters></start><formulas><expression>{!$Record__Prior.Status} {!$Record.Account.Name}</expression></formulas></Flow>',
        r
      );
      expect(fieldsOf(r, 'Case')).toEqual(['Origin', 'Status']);
    });
    it('ReportType multi-segment paths skip fields', () => {
      const one = run('ReportType', 'RT', {
        xml: '<columns><table>Car__c</table><field>Name</field></columns>'
      }).metadata;
      expect(fieldsOf(one, 'Car__c')).toEqual(['Name']);
      for (const t of ['Account.Contacts', 'Car__c.Parts__r']) {
        const m = run('ReportType', 'RT', {
          xml: `<columns><table>${t}</table><field>Email</field></columns>`
        }).metadata;
        expect(m.objects.size).toBe(1);
        expect(m.fields.size).toBe(0);
      }
    });
  });

  describe('linear-time scans and query shape', () => {
    const FAST_MS = 500;
    const timed = (fn: () => void): number => {
      const t = Date.now();
      fn();
      return Date.now() - t;
    };
    const scanAura = (text: string): Recorder => run('AuraDefinitionBundle', 'B', { walk: [file('x.cmp', text)] }).code;
    const scanHtml = (text: string): Recorder =>
      run('LightningComponentBundle', 'B', { walk: [file('x.html', text)] }).code;

    it('Apex X.SObjectType scan stays linear with many matches (repeated and distinct names)', () => {
      const repeated = 'Account.SObjectType;\n'.repeat(8_000);
      const distinct = Array.from({ length: 10_000 }, (_, i) => `Obj${i}.SObjectType;`).join('\n');
      expect(timed(() => scanApex(repeated, recorder()))).toBeLessThan(FAST_MS);
      expect(timed(() => scanApex(distinct, recorder()))).toBeLessThan(FAST_MS);
    });

    it('form, field and aura markup scans stay fast on unterminated tags (~400 KB)', () => {
      const forms = '<lightning-record-form '.repeat(18_000);
      const fields = '<lightning-input-field '.repeat(18_000);
      const aura = '<aura:attribute '.repeat(25_000);
      expect(timed(() => scanHtml(forms))).toBeLessThan(FAST_MS);
      expect(timed(() => scanHtml(fields))).toBeLessThan(FAST_MS);
      expect(timed(() => scanAura(aura))).toBeLessThan(FAST_MS);
      // many starts, one far `>`: each tag consumes the rest, so still linear
      expect(timed(() => scanHtml(`${forms}>`))).toBeLessThan(FAST_MS);
    });

    it('markup scans still read attributes on long inputs', () => {
      const pad = '<div></div>'.repeat(20_000);
      const r = scanHtml(
        `${pad}<lightning-record-form object-api-name="Car__c" fields="A__c"></lightning-record-form>`
      );
      expect([...r.objects]).toEqual(['Car__c']);
      expect(fieldsOf(r, 'Car__c')).toEqual(['A__c']);
      expect([...scanAura(`${pad}<aura:attribute name="c" type="Car__c"/>`).objects]).toEqual(['Car__c']);
    });

    it('TYPEOF handling is linear and a TYPEOF without END keeps the text', () => {
      expect(timed(() => splitSelect(`Name, ${'TYPEOF '.repeat(125_000)}`))).toBeLessThan(FAST_MS);
      expect(splitSelect('Name, TYPEOF What WHEN Account THEN Phone ELSE Name END, Industry')).toEqual([
        'Name',
        'Industry'
      ]);
    });

    it('a huge dynamic SOQL literal is scanned in linear time without dropping content', () => {
      const fieldsList = Array.from({ length: 60_000 }, (_, i) => `F${i}__c`).join(', ');
      const src = `String q = 'SELECT ${fieldsList} FROM Big__c'; Database.query(q);`;
      const r = recorder();
      expect(timed(() => scanApex(src, r))).toBeLessThan(FAST_MS * 2);
      expect([...r.objects]).toEqual(['Big__c']);
      expect(r.fields.get('Big__c')!.has('F59999__c')).toBe(true);
      const typeofs = `String q = 'SELECT ${'TYPEOF '.repeat(140_000)} FROM Big__c';`;
      expect(timed(() => scanApex(typeofs, recorder()))).toBeLessThan(FAST_MS * 2);
    });

    it('does not read prose starting with Select/Find as dynamic SOQL', () => {
      for (const text of [
        "System.debug('Select at least one record from the list');",
        "String m = 'Find the record in the list'; "
      ]) {
        const r = recorder();
        scanApex(text, r);
        expect([...r.objects]).toEqual([]);
      }
    });

    it('still reads real dynamic queries, by shape or by call', () => {
      const a = recorder();
      scanApex("String q = 'SELECT Id, Name FROM Account WHERE Id = :x'; ", a);
      expect([...a.objects]).toEqual(['Account']);
      const b = recorder();
      scanApex("Database.query('SELECT Name FROM thing');", b);
      expect([...b.objects]).toEqual(['thing']);
      const c = recorder();
      scanApex("List<List<SObject>> r = Search.query('FIND {x} RETURNING Contact(Email)');", c);
      expect([...c.objects]).toEqual(['Contact']);
    });

    it('reads a lowercase target, direct or held in a variable', () => {
      const a = recorder();
      scanApex("String q = 'select id from account'; Database.query(q);", a);
      expect([...a.objects]).toEqual(['account']);
      const b = recorder();
      scanApex("String q = 'select id, name from contact where id = :x'; List<SObject> r = Database.query(q);", b);
      expect([...b.objects]).toEqual(['contact']);
    });

    it('descendants handles a huge sibling list without a RangeError', () => {
      const root = { x: Array.from({ length: 300_000 }, () => 'v') };
      expect(descendants(root, 'x')).toHaveLength(300_000);
    });
  });
});
