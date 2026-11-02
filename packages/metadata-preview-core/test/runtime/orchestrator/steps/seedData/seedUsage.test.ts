import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  BLOCKED_STANDARD_OBJECTS,
  scanProjectUsage,
  seedObjectKind
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsage';

describe('seedObjectKind', () => {
  it.each(['Account', 'Contact', 'Opportunity'])('%s is standard', name => {
    expect(seedObjectKind(name)).toBe('standard');
  });

  it.each(['Car__c', 'ns__Car__c', 'npsp__Thing__c'])('%s is custom', name => {
    expect(seedObjectKind(name)).toBe('custom');
  });

  it.each([
    'Rule__mdt',
    'Event__e',
    'Remote__x',
    'Big__b',
    'Article__kav',
    'Car__Share',
    'Car__History',
    'Car__Feed',
    'Car__ChangeEvent',
    'ns__Rule__mdt',
    'ns__Obj__Share'
  ])('%s is excluded', name => {
    expect(seedObjectKind(name)).toBe('excluded');
  });

  it('excludes every one of the 17 blocklisted setup/system objects', async () => {
    const blocked = [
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
    ];
    expect(blocked).toHaveLength(17);
    expect([...BLOCKED_STANDARD_OBJECTS].sort()).toEqual(blocked);
    for (const name of blocked) expect(seedObjectKind(name)).toBe('excluded');
  });
});

const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';

describe('scanProjectUsage', () => {
  let root: string;
  const write = (rel: string, body: string): void => {
    const path = join(root, 'force-app/main/default', rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'seed-usage-'));
    write(
      'objects/Car__c/Car__c.object-meta.xml',
      `<?xml version="1.0"?><CustomObject ${NS}><label>Car</label><pluralLabel>Cars</pluralLabel><nameField><label>Name</label><type>Text</type></nameField><deploymentStatus>Deployed</deploymentStatus><sharingModel>ReadWrite</sharingModel></CustomObject>`
    );
    write(
      'objects/Account/fields/Tier__c.field-meta.xml',
      `<?xml version="1.0"?><CustomField ${NS}><fullName>Tier__c</fullName><type>Text</type><length>20</length><label>Tier</label></CustomField>`
    );
    write(
      'objects/Account/listViews/All.listView-meta.xml',
      `<?xml version="1.0"?><ListView ${NS}><fullName>All</fullName><columns>ACCOUNT.NAME</columns><columns>ACCOUNT.INDUSTRY</columns><filterScope>Everything</filterScope><label>All</label></ListView>`
    );
    write(
      'layouts/Contact-Contact Layout.layout-meta.xml',
      `<?xml version="1.0"?><Layout ${NS}><layoutSections><layoutColumns><layoutItems><field>Email</field></layoutItems></layoutColumns></layoutSections></Layout>`
    );
    write(
      'layouts/User-User Layout.layout-meta.xml',
      `<?xml version="1.0"?><Layout ${NS}><layoutSections><layoutColumns><layoutItems><field>Email</field></layoutItems></layoutColumns></layoutSections></Layout>`
    );
    write(
      'flexipages/Opp_Record.flexipage-meta.xml',
      `<?xml version="1.0"?><FlexiPage ${NS}><flexiPageRegions><itemInstances><fieldInstance><fieldItem>Record.Amount</fieldItem></fieldInstance></itemInstances><name>main</name><type>Region</type></flexiPageRegions><masterLabel>Opp</masterLabel><sobjectType>Opportunity</sobjectType><type>RecordPage</type></FlexiPage>`
    );
    write(
      'lwc/carCard/carCard.js',
      "import PRIORITY from '@salesforce/schema/Case.Priority';\nimport LEAD from '@salesforce/schema/Lead';"
    );
    write('lwc/carCard/carCard.html', '<template></template>');
    write(
      'lwc/carCard/carCard.js-meta.xml',
      `<?xml version="1.0"?><LightningComponentBundle ${NS}><apiVersion>62.0</apiVersion></LightningComponentBundle>`
    );
    write(
      'classes/CarService.cls',
      `public class CarService {
        public static List<Account> load() {
          return [SELECT Id, Rating, Owner.Name, (SELECT LastName FROM Contacts) FROM account WHERE Rating != null];
        }
        public static void make() { insert new Opportunity(StageName = 'New', CloseDate = Date.today()); }
      }`
    );
    write(
      'classes/CarService.cls-meta.xml',
      `<?xml version="1.0"?><ApexClass ${NS}><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>`
    );
    write('triggers/LeadTrigger.trigger', 'trigger LeadTrigger on Lead (before insert) {}');
    write(
      'triggers/LeadTrigger.trigger-meta.xml',
      `<?xml version="1.0"?><ApexTrigger ${NS}><apiVersion>62.0</apiVersion><status>Active</status></ApexTrigger>`
    );
    write(
      'flows/Case_Flow.flow-meta.xml',
      `<?xml version="1.0"?><Flow ${NS}><recordLookups><name>Find</name><object>Asset</object><filters><field>SerialNumber</field><operator>EqualTo</operator></filters><queriedFields>Status</queriedFields></recordLookups><start><object>Case</object><filters><field>Origin</field></filters></start><decisions><rules><conditions><leftValueReference>$Record.Reason</leftValueReference></conditions></rules></decisions><formulas><expression>{!$Record.Account.Name}</expression></formulas></Flow>`
    );
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('still finds metadata-declared objects but no code usage when the host has no readFile', async () => {
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile: undefined }));
    // Only the object folder name (no file read) survives; Apex/Flow/field usage is gone.
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.standardObjects).toEqual([]);
    expect(usage.fieldsInUse.size).toBe(0);
  });

  it('finds custom and standard objects and the fields the project uses', async () => {
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
    expect(usage.customObjects).toEqual(['Car__c']);
    expect(usage.standardObjects).toEqual(['Account', 'Asset', 'Case', 'Contact', 'Lead', 'Opportunity']);
    // Apex `FROM account` folds into the metadata casing; relationship paths and subqueries are skipped.
    expect(usage.fieldsInUse.get('Account')).toEqual(new Set(['tier__c', 'name', 'industry', 'rating']));
    expect(usage.fieldsInUse.get('Contact')).toEqual(new Set(['email']));
    expect(usage.fieldsInUse.get('Opportunity')).toEqual(new Set(['amount', 'stagename', 'closedate']));
    expect(usage.fieldsInUse.get('Case')).toEqual(new Set(['priority', 'reason']));
    expect(usage.fieldsInUse.get('Asset')).toEqual(new Set(['serialnumber', 'status']));
    expect(usage.fieldsInUse.has('Lead')).toBe(false);
  });
});
