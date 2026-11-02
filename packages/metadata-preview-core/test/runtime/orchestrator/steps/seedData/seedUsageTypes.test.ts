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
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.standardObjects).toEqual(['Account', 'Contact']);
    expect(usage.fieldsInUse.get('Car__c')).toEqual(new Set(['owner__c', 'price__c', 'account__c']));
    expect(usage.fieldsInUse.get('Account')).toEqual(new Set(['total__c']));
    expect(usage.definedObjects).toEqual([]);
  });

  it('reports objects defined in the project separately from referenced ones', async () => {
    write('objects/Car__c/Car__c.object-meta.xml', xml('CustomObject', '<label>Car</label>'));
    write('triggers/T.trigger', 'trigger T on Ghost__c (before insert) {}');
    write('triggers/T.trigger-meta.xml', xml('ApexTrigger', '<apiVersion>62.0</apiVersion><status>Active</status>'));
    const usage = await scan();
    expect(usage.customObjects).toEqual(['Car__c', 'Ghost__c']);
    expect(usage.definedObjects).toEqual(['Car__c']);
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
    expect(usage.standardObjects).toEqual(['Contact', 'Lead', 'Opportunity']);
    expect(usage.fieldsInUse.get('Lead')).toEqual(new Set(['rating']));
    expect(usage.fieldsInUse.get('Contact')).toEqual(new Set(['department']));
    expect(usage.fieldsInUse.get('Opportunity')).toEqual(new Set(['amount']));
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
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.standardObjects).toEqual(['Account', 'Case', 'Lead', 'Task']);
    expect(usage.fieldsInUse.get('Task')).toEqual(new Set(['subject']));
    expect(usage.fieldsInUse.get('Account')).toEqual(new Set(['name']));
  });

  it('reads profile field permissions that name objects outside the project', async () => {
    write(
      'profiles/Admin.profile-meta.xml',
      xml(
        'Profile',
        '<fieldPermissions><field>Account.Rating</field><readable>true</readable></fieldPermissions><objectPermissions><object>Car__c</object></objectPermissions>'
      )
    );
    const usage = await scan();
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.fieldsInUse.get('Account')).toEqual(new Set(['rating']));
  });

  it('reads report columns only when they name custom objects or are qualified', async () => {
    write(
      'reports/F/R.report-meta.xml',
      xml(
        'Report',
        '<columns><field>Car__c.Price__c</field></columns><columns><field>ACCOUNT.NAME</field></columns><reportType>Car__c</reportType>'
      )
    );
    const usage = await scan();
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.fieldsInUse.get('Car__c')).toEqual(new Set(['price__c']));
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
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.standardObjects).toEqual(['Case', 'Contact']);
    expect(usage.fieldsInUse.get('Contact')).toEqual(new Set(['title']));
    expect(usage.fieldsInUse.get('Case')).toEqual(new Set(['subject']));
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
    expect(usage.standardObjects).toEqual(['Lead', 'Opportunity']);
    expect(usage.fieldsInUse.get('Lead')).toEqual(new Set(['status']));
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
    expect(() => scan()).not.toThrow();
    const usage = await scan();
    expect(usage.customObjects).toEqual([]);
    // Only the well-formed sharing rule (a file-name object) survives.
    expect(usage.standardObjects).toEqual(['Lead']);
  });

  it('is table driven with one extractor per type', async () => {
    for (const type of [
      'CustomObject',
      'Layout',
      'Flow',
      'ApexClass',
      'Workflow',
      'Profile',
      'Report',
      'DuplicateRule'
    ]) {
      expect(typeof EXTRACTORS[type]).toBe('function');
    }
    // not verified / not implemented
    expect(EXTRACTORS.ForecastingType).toBeUndefined();
    expect(EXTRACTORS.OmniDataTransform).toBeUndefined();
  });
});
