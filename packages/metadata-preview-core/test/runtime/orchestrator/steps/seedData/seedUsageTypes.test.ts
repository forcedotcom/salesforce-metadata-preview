import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scanProjectUsage } from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsage';
import { EXTRACTORS } from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsageExtractors';

const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
const xml = (root: string, body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><${root} ${NS}>${body}</${root}>`;

describe('scanProjectUsage metadata types', () => {
  let root: string;
  const write = (rel: string, body: string): void => {
    const path = join(root, 'force-app/main/default', rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'seed-usage-types-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const scan = async () => await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());

  it('reads lookup targets, roll-up fields and the field itself from CustomField', async () => {
    write(
      'objects/Car__c/fields/Owner__c.field-meta.xml',
      xml(
        'CustomField',
        '<fullName>Owner__c</fullName><type>Lookup</type><referenceTo>Contact</referenceTo><label>x</label>'
      )
    );
    write(
      'objects/Account/fields/Total__c.field-meta.xml',
      xml(
        'CustomField',
        '<fullName>Total__c</fullName><type>Summary</type><summarizedField>Car__c.Price__c</summarizedField><summaryForeignKey>Car__c.Account__c</summaryForeignKey>'
      )
    );
    const usage = await scan();
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).toEqual(['account', 'contact']);
    expect(usage.fieldsInUse.get('car__c')).toEqual(new Set(['owner__c', 'price__c', 'account__c']));
    expect(usage.fieldsInUse.get('account')).toEqual(new Set(['total__c']));
    expect(usage.definedObjects).toEqual([]);
  });

  it('types custom fields for the local fallback and skips the rest', async () => {
    const field = (name: string, body: string): void =>
      write(`objects/Car__c/fields/${name}.field-meta.xml`, xml('CustomField', `<fullName>${name}</fullName>${body}`));
    field('Txt__c', '<type>Text</type><length>40</length>');
    field('Area__c', '<type>LongTextArea</type><length>32768</length>');
    field('Mail__c', '<type>Email</type>');
    field('Qty__c', '<type>Number</type><precision>5</precision><scale>0</scale>');
    field('Price__c', '<type>Currency</type><precision>10</precision><scale>2</scale>');
    field('Pct__c', '<type>Percent</type><precision>5</precision><scale>1</scale>');
    field('Dec__c', '<type>Number</type><precision>8</precision><scale>3</scale>');
    field('Day__c', '<type>Date</type>');
    field('When__c', '<type>DateTime</type>');
    field('Pick__c', '<type>Picklist</type>');
    field('Flag__c', '<type>Checkbox</type>');
    field('Auto__c', '<type>AutoNumber</type>');
    field('Calc__c', '<type>Number</type><precision>5</precision><scale>0</scale><formula>1+1</formula>');
    const defs = (await scan()).localFields.get('car__c')!;
    expect(defs.get('txt__c')).toEqual({ kind: 'string', length: 40 });
    expect(defs.get('area__c')).toEqual({ kind: 'string', length: 32768 });
    expect(defs.get('qty__c')).toEqual({ kind: 'int', precision: 5 });
    expect(defs.get('price__c')).toEqual({ kind: 'currency', precision: 10, scale: 2 });
    expect(defs.get('pct__c')).toEqual({ kind: 'percent', precision: 5, scale: 1 });
    expect(defs.get('dec__c')).toEqual({ kind: 'double', precision: 8, scale: 3 });
    expect(defs.get('day__c')).toEqual({ kind: 'date' });
    expect(defs.get('when__c')).toEqual({ kind: 'datetime' });
    for (const k of ['mail__c', 'pick__c', 'flag__c', 'auto__c', 'calc__c']) expect(defs.has(k)).toBe(false);
  });

  it('reads the Name field type from the CustomObject', async () => {
    write(
      'objects/Car__c/Car__c.object-meta.xml',
      xml('CustomObject', '<label>Car</label><nameField><label>Car No</label><type>AutoNumber</type></nameField>')
    );
    write(
      'objects/Van__c/Van__c.object-meta.xml',
      xml('CustomObject', '<label>Van</label><nameField><label>Name</label><type>Text</type></nameField>')
    );
    const usage = await scan();
    expect(usage.localNameTypes.get('car__c')).toBe('AutoNumber');
    expect(usage.localNameTypes.get('van__c')).toBe('Text');
  });

  it('reports objects defined in the project separately from referenced ones', async () => {
    write('objects/Car__c/Car__c.object-meta.xml', xml('CustomObject', '<label>Car</label>'));
    write('triggers/T.trigger', 'trigger T on Ghost__c (before insert) {}');
    write('triggers/T.trigger-meta.xml', xml('ApexTrigger', '<apiVersion>62.0</apiVersion><status>Active</status>'));
    const usage = await scan();
    expect(usage.customObjects).toEqual(['car__c', 'ghost__c']);
    expect(usage.definedObjects).toEqual(['car__c']);
  });

  it('takes the object from the file name for workflow, sharing rules and approval processes', async () => {
    write(
      'workflows/Lead.workflow-meta.xml',
      xml(
        'Workflow',
        '<rules><fullName>R</fullName><criteriaItems><field>Lead.Rating</field><operation>equals</operation></criteriaItems></rules>'
      )
    );
    write(
      'sharingRules/Contact.sharingRules-meta.xml',
      xml(
        'SharingRules',
        '<sharingCriteriaRules><fullName>R</fullName><criteriaItems><field>Department</field></criteriaItems></sharingCriteriaRules>'
      )
    );
    write(
      'approvalProcesses/Opportunity.Big.approvalProcess-meta.xml',
      xml(
        'ApprovalProcess',
        '<entryCriteria><criteriaItems><field>Opportunity.Amount</field></criteriaItems></entryCriteria><allowedSubmitters><type>owner</type></allowedSubmitters>'
      )
    );
    const usage = await scan();
    expect(usage.standardObjects).toEqual(['contact', 'lead', 'opportunity']);
    expect(usage.fieldsInUse.get('lead')).toEqual(new Set(['rating']));
    expect(usage.fieldsInUse.get('contact')).toEqual(new Set(['department']));
    expect(usage.fieldsInUse.get('opportunity')).toEqual(new Set(['amount']));
  });

  it('reads quick action, duplicate rule, queue and tab', async () => {
    write(
      'quickActions/Case.Log.quickAction-meta.xml',
      xml(
        'QuickAction',
        '<type>Create</type><targetObject>Task</targetObject><quickActionLayout><quickActionLayoutColumns><quickActionLayoutItems><field>Subject</field></quickActionLayoutItems></quickActionLayoutColumns></quickActionLayout>'
      )
    );
    write(
      'duplicateRules/Account.Dupes.duplicateRule-meta.xml',
      xml(
        'DuplicateRule',
        '<duplicateRuleFilter><duplicateRuleFilterItems><table>Account</table><field>Name</field></duplicateRuleFilterItems></duplicateRuleFilter>'
      )
    );
    write('queues/Q.queue-meta.xml', xml('Queue', '<queueSobject><sobjectType>Lead</sobjectType></queueSobject>'));
    write(
      'tabs/Car__c.tab-meta.xml',
      xml('CustomTab', '<customObject>true</customObject><motif>Custom1: Heart</motif>')
    );
    const usage = await scan();
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).toEqual(['account', 'case', 'lead', 'task']);
    expect(usage.fieldsInUse.get('task')).toEqual(new Set(['subject']));
    expect(usage.fieldsInUse.get('account')).toEqual(new Set(['name']));
  });

  const profile = (name: string, body: string, kind = 'profile'): void =>
    write(`${kind}s/${name}.${kind}-meta.xml`, xml(kind === 'profile' ? 'Profile' : 'PermissionSet', body));
  const perms =
    '<objectPermissions><object>Lead</object></objectPermissions><objectPermissions><object>Campaign</object></objectPermissions>' +
    '<fieldPermissions><field>Account.Rating</field></fieldPermissions><fieldPermissions><field>Lead.Status</field></fieldPermissions>';
  const accountElsewhere = (): void =>
    write(
      'objects/Account/fields/Tier__c.field-meta.xml',
      xml('CustomField', '<fullName>Tier__c</fullName><type>Text</type><length>10</length>')
    );

  it('security metadata never adds objects, only fields for objects found elsewhere', async () => {
    accountElsewhere();
    profile('Admin', perms);
    const usage = await scan();
    expect([...usage.standardObjects, ...usage.customObjects, ...usage.definedObjects]).toEqual(['account']);
    expect(usage.fieldsInUse.get('account')).toEqual(new Set(['tier__c', 'rating']));
    expect(usage.fieldsInUse.has('lead')).toBe(false);
  });

  it('is order independent: security scanned first or last gives the same usage', async () => {
    accountElsewhere();
    profile('Admin', perms);
    const a = await scan();
    rmSync(join(root, 'force-app/main/default/profiles'), { recursive: true });
    profile('Zed', perms);
    const b = await scan();
    expect(b).toEqual(a);
  });

  it('a custom object named only in a permission set is not added', async () => {
    profile('Ps', '<objectPermissions><object>Car__c</object></objectPermissions>', 'permissionset');
    const usage = await scan();
    expect(usage.customObjects).toEqual([]);
  });

  it('merges permission set fields for a custom object found elsewhere', async () => {
    write('objects/Car__c/Car__c.object-meta.xml', xml('CustomObject', '<label>Car</label>'));
    profile('Ps', '<fieldPermissions><field>Car__c.Price__c</field></fieldPermissions>', 'permissionset');
    const usage = await scan();
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.fieldsInUse.get('car__c')).toEqual(new Set(['price__c']));
  });

  it('reads report columns only when they name custom objects or are qualified', async () => {
    write(
      'reports/F/R.report-meta.xml',
      xml(
        'Report',
        '<columns><field>Car__c.Price__c</field></columns><columns><field>ACCOUNT.NAME</field></columns><reportType>CustomEntity$Car__c</reportType>'
      )
    );
    const usage = await scan();
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.fieldsInUse.get('car__c')).toEqual(new Set(['price__c']));
    expect(usage.standardObjects).toEqual([]);
  });

  it('reads Visualforce, Aura and LWC forms', async () => {
    write(
      'pages/P.page',
      '<apex:page standardController="Contact"><apex:inputField value="{!Contact.Title}"/></apex:page>'
    );
    write('pages/P.page-meta.xml', xml('ApexPage', '<apiVersion>62.0</apiVersion><label>P</label>'));
    write('aura/c/c.cmp', '<aura:component><aura:attribute name="car" type="Car__c"/></aura:component>');
    write('aura/c/c.cmp-meta.xml', xml('AuraDefinitionBundle', '<apiVersion>62.0</apiVersion>'));
    write(
      'lwc/f/f.html',
      '<template><lightning-record-edit-form object-api-name="Case"><lightning-input-field field-name="Subject"></lightning-input-field></lightning-record-edit-form></template>'
    );
    write('lwc/f/f.js', 'export default class F {}');
    write('lwc/f/f.js-meta.xml', xml('LightningComponentBundle', '<apiVersion>62.0</apiVersion>'));
    const usage = await scan();
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).toEqual(['case', 'contact']);
    expect(usage.fieldsInUse.get('contact')).toEqual(new Set(['title']));
    expect(usage.fieldsInUse.get('case')).toEqual(new Set(['subject']));
  });

  it('reads flow variables and dynamic choice sets', async () => {
    write(
      'flows/F.flow-meta.xml',
      xml(
        'Flow',
        '<variables><name>v</name><dataType>SObject</dataType><objectType>Opportunity</objectType></variables><dynamicChoiceSets><name>d</name><picklistObject>Lead</picklistObject><picklistField>Status</picklistField></dynamicChoiceSets>'
      )
    );
    const usage = await scan();
    expect(usage.standardObjects).toEqual(['lead', 'opportunity']);
    expect(usage.fieldsInUse.get('lead')).toEqual(new Set(['status']));
  });

  it('ignores malformed files, dynamic refs and non-API names', async () => {
    write(
      'sharingRules/Lead.sharingRules-meta.xml',
      xml(
        'SharingRules',
        '<sharingCriteriaRules><criteriaItems><field>X</field></criteriaItems></sharingCriteriaRules>'
      )
    );
    write('layouts/Broken.layout-meta.xml', '<Layout><layoutItems><field>');
    write(
      'flexipages/D.flexipage-meta.xml',
      xml('FlexiPage', '<sobjectType>{!x}</sobjectType><fieldItem>Record.A.B.C</fieldItem>')
    );
    write('classes/C.cls', "public class C { void m() { Database.query('SELECT Id FROM ' + x); } }");
    write('classes/C.cls-meta.xml', xml('ApexClass', '<apiVersion>62.0</apiVersion><status>Active</status>'));
    const usage = await scan();
    expect(usage.customObjects).toEqual([]);
    // Only the well-formed sharing rule (a file-name object) survives.
    expect(usage.standardObjects).toEqual(['lead']);
  });

  it('is table driven with one valid extractor per type', () => {
    const validNeeds = new Set(['xml', 'content', 'bundle', 'none']);
    for (const [type, extractor] of Object.entries(EXTRACTORS)) {
      expect(typeof extractor).toBe('function');
      const needs = Array.isArray(extractor.needs) ? extractor.needs : [extractor.needs];
      expect(needs.length).toBeGreaterThan(0);
      for (const need of needs)
        expect({ type, need, valid: validNeeds.has(need) }).toEqual({ type, need, valid: true });
    }
    for (const type of [
      'CustomObject',
      'CustomField',
      'Layout',
      'Flow',
      'ApexClass',
      'ApexTrigger',
      'Workflow',
      'Profile',
      'Report',
      'ReportType',
      'CustomTab',
      'LightningComponentBundle',
      'AuraDefinitionBundle',
      'DuplicateRule'
    ]) {
      expect(EXTRACTORS[type]).toBeDefined();
    }
    // not verified / not implemented
    expect(EXTRACTORS.ForecastingType).toBeUndefined();
    expect(EXTRACTORS.OmniDataTransform).toBeUndefined();
  });
});
