import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import {
  BLOCKED_STANDARD_OBJECTS,
  scanProjectUsage,
  seedObjectKind
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsage';

describe('seedObjectKind', () => {
  it('excludes mixed-case blocked names (as returned by describe.name) and keeps custom case-insensitive', () => {
    expect(seedObjectKind('User')).toBe('excluded');
    expect(seedObjectKind('GROUP')).toBe('excluded');
    expect(seedObjectKind('PermissionSet')).toBe('excluded');
    expect(seedObjectKind('CAR__C')).toBe('custom');
  });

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

  it('excludes the setup, email, code, access and system objects, case-insensitively', () => {
    const blocked = [
      'OrgWideEmailAddress',
      'EmailTemplate',
      'EmailMessage',
      'Folder',
      'CollaborationGroup',
      'CollaborationGroupMember',
      'Document',
      'ContentVersion',
      'ContentDocument',
      'ContentWorkspace',
      'BrandTemplate',
      'Letterhead',
      'EmailServicesFunction',
      'ApexClass',
      'ApexTrigger',
      'ApexPage',
      'ApexComponent',
      'CustomObject',
      'Scontrol',
      'GroupMember',
      'QueueSobject',
      'UserRole',
      'UserLicense',
      'PermissionSetGroup',
      'PermissionSetLicense',
      'Profile',
      'Organization',
      'Network',
      'Site',
      'Territory2',
      'Territory2Model',
      'AsyncApexJob',
      'CronTrigger',
      'ProcessInstance',
      'LoginHistory',
      'FeedItem',
      'Topic',
      'EntitySubscription',
      'User',
      'Group',
      'Queue',
      'RecordType',
      'StaticResource'
    ];
    for (const name of blocked) {
      expect(BLOCKED_STANDARD_OBJECTS.has(name.toLowerCase())).toBe(true);
      expect(seedObjectKind(name)).toBe('excluded');
    }
    for (const name of [...BLOCKED_STANDARD_OBJECTS]) expect(name).toBe(name.toLowerCase());
    expect(seedObjectKind('ACCOUNT')).toBe('standard');
    expect(seedObjectKind('CAR__C')).toBe('custom');
  });

  it.each([
    'Car__history',
    'Car__SHARE',
    'Car__feed',
    'Car__ChangeEvent',
    'Car__Tag',
    'Evt__e',
    'Big__b',
    'Ext__x',
    'Cfg__mdt'
  ])('suffix %s is excluded', name => {
    expect(seedObjectKind(name)).toBe('excluded');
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
      `<?xml version="1.0"?><Flow ${NS}><recordLookups><name>Find</name><object>Asset</object><filters><field>SerialNumber</field><operator>EqualTo</operator></filters><queriedFields>Status</queriedFields></recordLookups><start><object>Case</object><filters><field>Origin</field></filters></start><decisions><rules><conditions><leftValueReference>$Record.Reason</leftValueReference><rightValueReference>$Record__Prior.Status</rightValueReference></conditions></rules></decisions><formulas><expression>{!$Record.Account.Name}</expression></formulas></Flow>`
    );
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('still finds metadata-declared objects but no code usage when the host has no readFile', async () => {
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile: undefined }));
    // Only the object folder name (no file read) survives; Apex/Flow/field usage is gone.
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).toEqual([]);
    expect(usage.fieldsInUse.size).toBe(0);
  });

  it('finds custom and standard objects and the fields the project uses', async () => {
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).toEqual(['account', 'asset', 'case', 'contact', 'lead', 'opportunity']);
    // Apex `FROM account` folds into the metadata casing; relationship paths and subqueries are skipped.
    expect(usage.fieldsInUse.get('account')).toEqual(new Set(['tier__c', 'name', 'industry', 'rating']));
    expect(usage.fieldsInUse.get('contact')).toEqual(new Set(['email']));
    expect(usage.fieldsInUse.get('opportunity')).toEqual(new Set(['amount', 'stagename', 'closedate']));
    expect(usage.fieldsInUse.get('case')).toEqual(new Set(['priority', 'reason', 'origin', 'status']));
    expect(usage.fieldsInUse.get('asset')).toEqual(new Set(['serialnumber', 'status']));
    expect(usage.fieldsInUse.has('lead')).toBe(false);
  });
});

describe('scanProjectUsage loading', () => {
  let root: string;
  const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
  const write = (rel: string, content: string): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  };
  const logger = () => {
    const l: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    l.child = () => l;
    return l;
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'seed-load-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('classifies Apex-only blocked objects as excluded regardless of case, and CAR__C as custom', async () => {
    write(
      'force-app/classes/Q.cls',
      'public class Q { void f(){ List<SObject> a = [SELECT Id FROM USER]; List<SObject> b = [SELECT Id FROM group]; List<SObject> c = [SELECT Name FROM CAR__C]; } }'
    );
    write('force-app/classes/Q.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).not.toContain('user');
    expect(usage.standardObjects).not.toContain('group');
    expect(usage.customObjects).not.toContain('user');
  });

  it('never reads a StaticResource (no extractor)', async () => {
    write(
      'force-app/staticresources/Logo.resource-meta.xml',
      `<StaticResource ${NS}><contentType>image/png</contentType></StaticResource>`
    );
    write('force-app/staticresources/Logo.png', 'binary');
    const readFile = jest.fn(async () => '');
    await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }));
    expect(readFile).not.toHaveBeenCalled();
  });

  it('reads and parses a shared parent xml once for many children', async () => {
    const alerts = Array.from(
      { length: 5 },
      (_, i) => `<alerts><fullName>A${i}</fullName><description>d</description><template>t</template></alerts>`
    ).join('');
    write('force-app/workflows/Account.workflow-meta.xml', `<Workflow ${NS}>${alerts}</Workflow>`);
    const reads: string[] = [];
    const readFile = jest.fn(async (p: string) => {
      reads.push(p);
      return (await import('node:fs')).promises.readFile(p, 'utf8');
    });
    await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }));
    const wf = reads.filter(p => p.endsWith('Account.workflow-meta.xml'));
    expect(wf).toHaveLength(1);
  });

  it('never exceeds 16 concurrent reads', async () => {
    for (let i = 0; i < 40; i++) {
      write(`force-app/classes/C${i}.cls`, 'public class C {}');
      write(`force-app/classes/C${i}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    }
    let active = 0;
    let peak = 0;
    const readFile = async (): Promise<string> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 2));
      active--;
      return '';
    };
    await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(16);
  });

  it('skips an oversize file with a warning', async () => {
    write(
      'force-app/classes/Big.cls',
      'public class Big { void f(){ List<Account> a = [SELECT Name FROM Account]; } }'
    );
    write('force-app/classes/Big.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    const base = createNodeProjectFiles();
    const statPath = async (p: string) => ({
      ...(await base.statPath!(p))!,
      size: p.endsWith('.cls') ? 5 * 1024 * 1024 : 10
    });
    const l = logger();
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ statPath }), l);
    expect(usage.standardObjects).not.toContain('account');
    expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('exceeds'));
  });

  it('builds a virtual tree when the host provides listFiles', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const spy = jest.spyOn(ComponentSet, 'fromSource');
    const listFiles = jest.fn(async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')]);
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }));
    expect(listFiles).toHaveBeenCalledWith([join(root, 'force-app')]);
    expect(spy.mock.calls[0][0]).toEqual(expect.objectContaining({ tree: expect.anything() }));
    expect(usage.customObjects).toEqual(['car__c']);
  });

  it('warns and returns an empty usage when fromSource throws', async () => {
    jest.spyOn(ComponentSet, 'fromSource').mockImplementation(() => {
      throw new Error('boom');
    });
    const l = logger();
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles(), l);
    expect(usage.customObjects).toEqual([]);
    expect(usage.standardObjects).toEqual([]);
    expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('scanProjectUsage memory, abort and caps', () => {
  const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
  {
    let root: string;
    const write = (rel: string, body: string): void => {
      const path = join(root, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    };
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'seed-usage-mem-'));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    it('returns the same usage whatever order reads finish in', async () => {
      for (let i = 0; i < 12; i++) {
        write(`force-app/classes/C${i}.cls`, `public class C${i} { void f(){ x = [SELECT Name FROM Obj${i}__c]; } }`);
        write(`force-app/classes/C${i}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      }
      const base = createNodeProjectFiles();
      const slow = createNodeProjectFiles({
        readFile: async p => {
          await new Promise(r => setTimeout(r, Math.random() * 5));
          return base.readFile!(p);
        }
      });
      const a = await scanProjectUsage([join(root, 'force-app')], base);
      const b = await scanProjectUsage([join(root, 'force-app')], slow);
      expect(b.customObjects).toEqual(a.customObjects);
      expect(a.customObjects).toHaveLength(12);
    });

    it('returns nothing when already aborted', async () => {
      write('force-app/classes/C.cls', 'public class C { void f(){ x = [SELECT Name FROM Obj__c]; } }');
      write('force-app/classes/C.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      const ac = new AbortController();
      ac.abort();
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles(), undefined, ac.signal);
      expect(usage.customObjects).toEqual([]);
    });

    it('stops reading after an abort mid-scan', async () => {
      for (let i = 0; i < 60; i++) {
        write(`force-app/classes/C${i}.cls`, 'public class C {}');
        write(`force-app/classes/C${i}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      }
      const ac = new AbortController();
      let reads = 0;
      const readFile = async (): Promise<string> => {
        if (++reads === 5) ac.abort();
        await new Promise(r => setTimeout(r, 2));
        return '';
      };
      await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }), undefined, ac.signal);
      expect(reads).toBeLessThan(60);
    });

    it('counts @IsTest classes as no usage', async () => {
      write('force-app/classes/T.cls', '@IsTest public class T { void f(){ insert new Ghost__c(Foo__c = 1); } }');
      write('force-app/classes/T.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      write('force-app/classes/C.cls', 'public class C { void f(){ x = [SELECT Name FROM Real__c]; } }');
      write('force-app/classes/C.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
      expect(usage.customObjects).toEqual(['real__c']);
    });
  }
});
