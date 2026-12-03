import { createNodeProjectFiles } from '../../../../helpers/nodeProjectFiles';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { trySymlink } from '../../../../helpers/symlink';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { XMLValidator } from 'fast-xml-parser';
import { ComponentSet, VirtualTreeContainer } from '@salesforce/source-deploy-retrieve';
import {
  EXTRACTORS,
  ExtractContext,
  Extractor,
  parseXml
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsageExtractors';
import {
  BLOCKED_STANDARD_OBJECTS,
  createLimiter,
  dropOrphanMeta,
  isObjectFile,
  LARGE_FILE_WARN_BYTES,
  MAX_FILE_BYTES,
  MAX_SCAN_FILES,
  resolveDir,
  SCAN_TIME_BUDGET_MS,
  scanProjectUsage,
  seedObjectKind,
  UNSEEDABLE_STANDARD_OBJECTS
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedUsage';

describe('createLimiter', () => {
  it('hands a freed slot to the next waiter, so a caller arriving in the gap waits', async () => {
    const limit = createLimiter(1);
    let started = 0;
    let releaseFirst!: () => void;
    let releaseRest!: () => void;
    const first = new Promise<void>(r => (releaseFirst = r));
    const rest = new Promise<void>(r => (releaseRest = r));
    const a = limit(() => {
      started++;
      return first;
    });
    const b = limit(() => {
      started++;
      return rest;
    }); // waits for a's slot
    let c: Promise<void> | undefined;
    // Registered after the limiter awaits `first`, so it runs after a's slot frees and before b resumes.
    void first.then(() => {
      c = limit(() => {
        started++;
        return rest;
      });
    });
    releaseFirst();
    await a;
    await new Promise(r => setImmediate(r));
    expect(started).toBe(2);
    releaseRest();
    await Promise.all([b, c]);
    expect(started).toBe(3);
  });
});

describe('seedObjectKind', () => {
  it('excludes mixed-case blocked names (as returned by describe.name) and keeps custom case-insensitive', () => {
    expect(seedObjectKind('User')).toBe('excluded');
    expect(seedObjectKind('GROUP')).toBe('excluded');
    expect(seedObjectKind('PermissionSet')).toBe('excluded');
    expect(seedObjectKind('CAR__C')).toBe('custom');
    expect(seedObjectKind('Foo__C')).toBe('custom');
    expect(seedObjectKind('ACCOUNT')).toBe('standard');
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

describe.each([['with listFiles', createNodeProjectFiles]])('scanProjectUsage (%s)', (_label, make) => {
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
    const usage = await scanProjectUsage([join(root, 'force-app')], make({ readFile: undefined }));
    // Only the object folder name (no file read) survives; Apex/Flow/field usage is gone.
    expect(usage.customObjects).toEqual(['car__c']);
    expect(usage.standardObjects).toEqual([]);
    expect(usage.fieldsInUse.size).toBe(0);
  });

  it('finds custom and standard objects and the fields the project uses', async () => {
    const usage = await scanProjectUsage([join(root, 'force-app')], make());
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
  /** Let the scan run until it parks on pending reads, release them (newest first), repeat until it settles. */
  const pump = async <T>(scan: Promise<T>, waiting: Array<() => void>): Promise<T> => {
    let done = false;
    const settled = scan.finally(() => {
      done = true;
    });
    while (!done) {
      await new Promise(r => setImmediate(r));
      while (waiting.length > 0) waiting.pop()!();
    }
    return settled;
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

  it.each(['pricebookentry', 'opportunitylineitem', 'orderitem', 'quotelineitem', 'campaignmember'])(
    '%s is excluded with a reason',
    name => {
      expect(UNSEEDABLE_STANDARD_OBJECTS.get(name)).toEqual(expect.any(String));
      expect(seedObjectKind(name)).toBe('excluded');
      expect(seedObjectKind(name.toUpperCase())).toBe('excluded');
    }
  );

  it('reports the unseedable objects the project uses, with reasons, and does not list them as standard', async () => {
    write(
      'force-app/classes/Q.cls',
      'public class Q { void f(){ List<SObject> a = [SELECT Id FROM PricebookEntry]; List<SObject> b = [SELECT Id FROM Account]; } }'
    );
    write('force-app/classes/Q.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
    expect(usage.standardObjects).toEqual(['account']);
    expect(usage.unseedable).toEqual([
      { name: 'pricebookentry', reason: UNSEEDABLE_STANDARD_OBJECTS.get('pricebookentry') }
    ]);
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

  it('never exceeds 16 concurrent reads', async () => {
    for (let i = 0; i < 40; i++) {
      write(`force-app/classes/C${i}.cls`, 'public class C {}');
      write(`force-app/classes/C${i}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    }
    let active = 0;
    let peak = 0;
    const waiting: Array<() => void> = [];
    // Every read parks until the pump below releases the whole batch, so the workers saturate the limit.
    const readFile = async (): Promise<string> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(r => waiting.push(r));
      active--;
      return '';
    };
    await pump(scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile })), waiting);
    expect(peak).toBe(16);
  });

  describe('file size cap', () => {
    const sized = (clsSize: number) => {
      const base = createNodeProjectFiles();
      return createNodeProjectFiles({
        statPath: async (p: string) => ({ ...(await base.statPath!(p))!, size: p.endsWith('.cls') ? clsSize : 10 })
      });
    };
    const writeClass = (name: string, object: string): void => {
      write(
        `force-app/classes/${name}.cls`,
        `public class ${name} { void f(){ List<${object}> a = [SELECT Name FROM ${object}]; } }`
      );
      write(`force-app/classes/${name}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    };

    it('caps one file at 5 MiB and warns from 2 MiB', () => {
      expect(MAX_FILE_BYTES).toBe(5 * 1024 * 1024);
      expect(LARGE_FILE_WARN_BYTES).toBe(2 * 1024 * 1024);
    });

    it('skips a file over the cap: no refs, one summary warn for the scan, no debug', async () => {
      writeClass('Big', 'Account');
      writeClass('Huge', 'Contact');
      const l = logger();
      const usage = await scanProjectUsage([join(root, 'force-app')], sized(MAX_FILE_BYTES + 1), l);
      expect(usage.standardObjects).toEqual([]);
      expect(l.warn).toHaveBeenCalledTimes(1);
      expect(l.warn).toHaveBeenCalledWith(expect.stringMatching(/^Large files in seed usage scan \(2\): /));
      expect(l.warn).toHaveBeenCalledWith(expect.stringMatching(/Big\.cls \(5242881 bytes, skipped\)/));
      expect(l.warn).toHaveBeenCalledWith(expect.stringMatching(/Huge\.cls \(5242881 bytes, skipped\)/));
      expect(l.debug).not.toHaveBeenCalled();
    });

    it('reads a file at the cap and lists it once, saying read', async () => {
      writeClass('Mid', 'Account');
      const l = logger();
      const usage = await scanProjectUsage([join(root, 'force-app')], sized(MAX_FILE_BYTES), l);
      expect(usage.standardObjects).toContain('account');
      expect(l.warn).toHaveBeenCalledTimes(1);
      expect(l.warn).toHaveBeenCalledWith(expect.stringMatching(/\(1\): .*Mid\.cls \(5242880 bytes, read\)/));
    });

    it('logs ONE warn listing every file over 2 MiB, read and skipped, with sizes', async () => {
      writeClass('Three', 'Account');
      writeClass('Six', 'Contact');
      const base = createNodeProjectFiles();
      const files = createNodeProjectFiles({
        statPath: async (p: string) => ({
          ...(await base.statPath!(p))!,
          size: p.endsWith('Three.cls') ? 3 * 1024 * 1024 : p.endsWith('Six.cls') ? 6 * 1024 * 1024 : 10
        })
      });
      const l = logger();
      const usage = await scanProjectUsage([join(root, 'force-app')], files, l);
      expect(usage.standardObjects).toEqual(['account']);
      expect(l.warn).toHaveBeenCalledTimes(1);
      const message = (l.warn as jest.Mock).mock.calls[0][0] as string;
      expect(message).toMatch(/^Large files in seed usage scan \(2\): /);
      expect(message).toMatch(/Three\.cls \(3145728 bytes, read\)/);
      expect(message).toMatch(/Six\.cls \(6291456 bytes, skipped\)/);
    });

    it.each([[1024 * 1024], [LARGE_FILE_WARN_BYTES]])('reads a %i byte file without a warn', async size => {
      writeClass('Small', 'Account');
      const l = logger();
      const usage = await scanProjectUsage([join(root, 'force-app')], sized(size), l);
      expect(usage.standardObjects).toContain('account');
      expect(l.warn).not.toHaveBeenCalled();
    });
  });

  it.each([['with listFiles', createNodeProjectFiles]])(
    'skips a symlink whose target exceeds the size cap (%s)',
    async (_label, make) => {
      write(
        'force-app/classes/Real.cls',
        'public class Real { void f(){ List<Account> a = [SELECT Name FROM Account]; } }'
      );
      write('force-app/classes/Real.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      // Inside the source root (so containment passes) but not a component itself.
      const big = join(root, 'force-app/other/big.txt');
      mkdirSync(dirname(big), { recursive: true });
      writeFileSync(
        big,
        `public class Big { void f(){ List<Contact> a = [SELECT Name FROM Contact]; } }${' '.repeat(MAX_FILE_BYTES)}`
      );
      if (!trySymlink(big, join(root, 'force-app/classes/Link.cls'))) return;
      write('force-app/classes/Link.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      const l = logger();
      const usage = await scanProjectUsage([join(root, 'force-app')], make(), l);
      expect(usage.standardObjects).toContain('account');
      expect(usage.standardObjects).not.toContain('contact');
      expect(l.warn).toHaveBeenCalledWith(expect.stringMatching(/Link\.cls.*skipped/));
    }
  );

  it.each([['realPath'], ['statPath'], ['isPathInside']] as const)(
    'fails closed: reads no file when the host has readFile but no %s',
    async missing => {
      write(
        'force-app/classes/Real.cls',
        'public class Real { void f(){ List<Account> a = [SELECT Name FROM Account]; } }'
      );
      write('force-app/classes/Real.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      const readFile = jest.fn(
        async () => 'public class Real { void f(){ List<Account> a = [SELECT Name FROM Account]; } }'
      );
      const l = logger();
      const usage = await scanProjectUsage(
        [join(root, 'force-app')],
        createNodeProjectFiles({ [missing]: undefined, readFile }),
        l
      );
      expect(readFile).not.toHaveBeenCalled();
      expect(usage.standardObjects).toEqual([]);
      // A host without isPathInside cannot list-and-group files at all; the other two fail the read guard.
      expect(l.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          missing === 'isPathInside' ? 'listFiles/isPathInside' : 'statPath/realPath/isPathInside'
        )
      );
    }
  );

  describe.each([
    // A host listing that does NOT refuse links (the reader must still contain them).
    [
      'with an unconfined listFiles',
      () =>
        createNodeProjectFiles({
          listFiles: async roots =>
            roots.flatMap(r =>
              readdirSync(r, { recursive: true, encoding: 'utf8' })
                .map(rel => join(r, rel))
                .filter(f => statSync(f).isFile())
            )
        })
    ]
  ])('symlink containment (%s)', (_label, make) => {
    const apexMeta = `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`;
    const cls = (object: string): string =>
      `public class C { void f(){ List<${object}> a = [SELECT Name FROM ${object}]; } }`;

    it('reads an in-root symlink, skips an out-of-root one, and still finds a plain file', async () => {
      write('force-app/classes/Plain.cls', cls('Opportunity'));
      write('force-app/classes/Plain.cls-meta.xml', apexMeta);
      const inside = join(root, 'force-app/other/inside.txt');
      mkdirSync(dirname(inside), { recursive: true });
      writeFileSync(inside, cls('Account'));
      const outside = join(root, 'outside.txt');
      writeFileSync(outside, cls('Contact'));
      if (!trySymlink(inside, join(root, 'force-app/classes/In.cls'))) return;
      expect(trySymlink(outside, join(root, 'force-app/classes/Out.cls'))).toBe(true);
      write('force-app/classes/In.cls-meta.xml', apexMeta);
      write('force-app/classes/Out.cls-meta.xml', apexMeta);
      const usage = await scanProjectUsage([join(root, 'force-app')], make());
      expect(usage.standardObjects).toContain('opportunity');
      expect(usage.standardObjects).toContain('account');
      expect(usage.standardObjects).not.toContain('contact');
    });

    it('skips a file reached through a symlinked directory that leaves the source roots', async () => {
      write('force-app/classes/Plain.cls', cls('Opportunity'));
      write('force-app/classes/Plain.cls-meta.xml', apexMeta);
      // outside/ holds real files; force-app/linked is a directory link to it. The files themselves are not links.
      const outsideDir = join(root, 'outside');
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(join(outsideDir, 'Esc.cls'), cls('Contact'));
      writeFileSync(join(outsideDir, 'Esc.cls-meta.xml'), apexMeta);
      if (!trySymlink(outsideDir, join(root, 'force-app/linked'), 'dir')) return;
      const usage = await scanProjectUsage([join(root, 'force-app')], make());
      expect(usage.standardObjects).toContain('opportunity');
      expect(usage.standardObjects).not.toContain('contact');
    });
  });

  it('reads the real path it checked, not the path it was given', async () => {
    const apexMeta = `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`;
    const body = 'public class C { void f(){ List<Account> a = [SELECT Name FROM Account]; } }';
    write('force-app/classes/C.cls', body);
    write('force-app/classes/C.cls-meta.xml', apexMeta);
    const base = createNodeProjectFiles();
    const real = join(root, 'force-app/classes/Real.cls');
    write('force-app/classes/Real.cls', body);
    const readFile = jest.fn(base.readFile!);
    await scanProjectUsage(
      [join(root, 'force-app')],
      createNodeProjectFiles({
        readFile,
        realPath: async p => (p.endsWith('C.cls') ? real : base.realPath!(p))
      })
    );
    expect(readFile).toHaveBeenCalledWith(real);
    expect(readFile).not.toHaveBeenCalledWith(join(root, 'force-app/classes/C.cls'));
  });

  it('asks the host for one past the cap', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const listFiles = jest.fn(async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')]);
    await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }));
    // The host is asked for one more than the cap, so an over-cap tree is still detectable.
    expect(listFiles.mock.calls[0]).toEqual([[join(root, 'force-app')], MAX_SCAN_FILES + 1]);
  });

  it('over the cap, scans object folders first, cuts the path-order tail, and warns', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    write(
      'force-app/workflows/Lead.workflow-meta.xml',
      `<Workflow ${NS}><rules><fullName>R</fullName><criteriaItems><field>Lead.Industry</field><operation>equals</operation><value>x</value></criteriaItems></rules></Workflow>`
    );
    write('force-app/aaa/Cut.flow-meta.xml', `<Flow ${NS}><start><object>Case</object></start></Flow>`);
    const junk = Array.from({ length: MAX_SCAN_FILES - 1 }, (_, i) =>
      join(root, `force-app/junk/f${String(i).padStart(6, '0')}.txt`)
    );
    // MAX_SCAN_FILES + 2 files. The object file is listed last; the workflow sorts after the junk.
    const listed = [
      join(root, 'force-app/workflows/Lead.workflow-meta.xml'),
      ...junk,
      join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')
    ];
    expect(listed.length).toBe(MAX_SCAN_FILES + 1);
    const l = logger();
    const usage = await scanProjectUsage(
      [join(root, 'force-app')],
      createNodeProjectFiles({ listFiles: async () => listed }),
      l
    );
    expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('object folders first'));
    expect(usage.customObjects).toEqual(['car__c']);
    // Cut: sorted after 'junk', beyond the cap.
    expect(usage.standardObjects).not.toContain('lead');
    expect(usage.truncated).toBe(true);
  });

  it('ranks only object, field and .object files first: a nested .../objects/foo/b.cls is cut', async () => {
    const fieldRel = 'force-app/main/default/objects/Foo__c/fields/Bar__c.field-meta.xml';
    write(fieldRel, `<CustomField ${NS}><fullName>Bar__c</fullName><type>Text</type><length>9</length></CustomField>`);
    write(
      'force-app/zzz/objects/foo/b.cls',
      'public class B { void f(){ List<Contact> a = [SELECT Name FROM Contact]; } }'
    );
    write('force-app/zzz/objects/foo/b.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
    const junk = Array.from({ length: MAX_SCAN_FILES - 2 }, (_, i) =>
      join(root, `force-app/junk/f${String(i).padStart(6, '0')}.txt`)
    );
    // MAX_SCAN_FILES + 1 files, so one is cut. The nested .cls pair sorts after the junk, so if it does not
    // rank first it is the one cut; if it ranked first (any file under an objects/ folder), junk would be cut.
    const listed = [
      join(root, 'force-app/zzz/objects/foo/b.cls'),
      join(root, 'force-app/zzz/objects/foo/b.cls-meta.xml'),
      ...junk,
      join(root, fieldRel)
    ];
    expect(listed.length).toBe(MAX_SCAN_FILES + 1);
    const usage = await scanProjectUsage(
      [join(root, 'force-app')],
      createNodeProjectFiles({ listFiles: async () => listed }),
      logger()
    );
    expect(usage.customObjects).toContain('foo__c');
    expect(usage.standardObjects).not.toContain('contact');
  });

  it.each([['/'], ['\\']])('over the cap, cuts the same file whichever separator the host uses (%s)', async sep => {
    const p = (...parts: string[]): string => parts.join(sep);
    // '/' sorts before '0' but '\\' sorts after it, so a raw-string sort would cut a different file for backslashes.
    // On the slashed form, `force-app/dir/x.txt` < `force-app/dir0y.txt`, so dir0y is the one cut.
    const junk = Array.from({ length: MAX_SCAN_FILES - 1 }, (_, i) =>
      p('force-app', 'aaa', `f${String(i).padStart(6, '0')}.txt`)
    );
    const kept = p('force-app', 'dir', 'x.txt');
    const cut = p('force-app', 'dir0y.txt');
    const listed = [cut, ...junk, kept];
    expect(listed.length).toBe(MAX_SCAN_FILES + 1);
    // isPathInside says no to every file, so each file that survives the cap is seen exactly once and nothing is scanned.
    const seen = new Set<string>();
    await scanProjectUsage(
      ['force-app'],
      createNodeProjectFiles({
        listFiles: async () => listed,
        isPathInside: (_root, file) => {
          seen.add(file);
          return false;
        }
      }),
      logger()
    );
    expect(seen.size).toBe(MAX_SCAN_FILES);
    expect(seen.has(kept)).toBe(true);
    expect(seen.has(cut)).toBe(false);
  });

  it('still picks up Workflow field refs on the listFiles path (virtual tree reads empty contents)', async () => {
    write(
      'force-app/workflows/Lead.workflow-meta.xml',
      `<Workflow ${NS}><fieldUpdates><fullName>U</fullName><field>Rating</field><name>U</name><operation>Literal</operation></fieldUpdates>` +
        `<rules><fullName>R</fullName><criteriaItems><field>Lead.Industry</field><operation>equals</operation><value>x</value></criteriaItems></rules></Workflow>`
    );
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
    expect(usage.standardObjects).toContain('lead');
    expect([...(usage.fieldsInUse.get('lead') ?? [])]).toContain('industry');
  });

  describe('shared cache', () => {
    // No built-in pair shares a path today (SDR gives a CustomObject no children for inline fields), so a
    // temporary WorkflowAlert extractor models the CustomObject + CustomField case on one Workflow file.
    const alert = (i: number): string =>
      `<alerts><fullName>A${i}</fullName><description>d</description><template>t</template></alerts>`;
    const wfPath = (): string => join(root, 'force-app/workflows/Account.workflow-meta.xml');
    const writeWorkflow = (alerts: number): void =>
      write(
        'force-app/workflows/Account.workflow-meta.xml',
        `<Workflow ${NS}>${Array.from({ length: alerts }, (_, i) => alert(i)).join('')}</Workflow>`
      );
    interface Call {
      type: string;
      before: boolean;
      after: boolean;
    }
    const original = { Workflow: EXTRACTORS.Workflow };
    let calls: Call[];
    let cache: Map<string, unknown> | undefined;
    let onCall: (index: number) => void;

    /** Wrap the Workflow extractor and add WorkflowAlert; each call records whether the xml cache holds the file. */
    const install = (): void => {
      calls = [];
      cache = undefined;
      onCall = () => undefined;
      const wrap = (type: string, inner: Extractor | undefined): Extractor =>
        Object.assign(
          (ctx: ExtractContext) => {
            cache = ctx.xmlCache;
            const index = calls.length;
            const call: Call = { type, before: !!ctx.xmlCache?.has(wfPath()), after: false };
            calls.push(call);
            if (inner) inner(ctx);
            else parseXml(ctx.read, ctx.component.xml, ctx.logger, ctx.xmlCache);
            call.after = !!ctx.xmlCache?.has(wfPath());
            onCall(index);
          },
          { needs: 'xml' as const }
        );
      EXTRACTORS.Workflow = wrap('Workflow', original.Workflow);
      EXTRACTORS.WorkflowAlert = wrap('WorkflowAlert', undefined);
    };
    afterEach(() => {
      EXTRACTORS.Workflow = original.Workflow;
      delete EXTRACTORS.WorkflowAlert;
    });

    // The default virtual tree holds empty files, so SDR cannot split a Workflow into its children. Give it the
    // real contents here: two components (parent + child) then share one path, which is what this block tests.
    beforeEach(() => {
      jest.spyOn(VirtualTreeContainer, 'fromFilePaths').mockImplementation(files => {
        const dirs = new Map<string, Array<string | { name: string; data: Buffer }>>();
        const add = (dir: string, child: string | { name: string; data: Buffer }): void => {
          const children = dirs.get(dir) ?? [];
          if (
            !children.some(
              c => (typeof c === 'string' ? c : c.name) === (typeof child === 'string' ? child : child.name)
            )
          )
            children.push(child);
          dirs.set(dir, children);
        };
        for (const f of files) {
          add(dirname(f), { name: basename(f), data: readFileSync(f) });
          for (let d = dirname(f); dirname(d) !== d; d = dirname(d)) add(dirname(d), basename(d));
        }
        return new VirtualTreeContainer([...dirs].map(([dirPath, children]) => ({ dirPath, children })));
      });
    });

    const scan = (readFile: (p: string) => Promise<string>, signal?: AbortSignal) =>
      scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }), undefined, signal);
    const counted = () => {
      const base = createNodeProjectFiles();
      return jest.fn(base.readFile!);
    };

    it('reads and parses a path shared by two extractors once, then releases it', async () => {
      writeWorkflow(1);
      install();
      const readFile = counted();
      const validate = jest.spyOn(XMLValidator, 'validate');
      await scan(readFile);
      expect(calls).toHaveLength(2);
      expect(readFile.mock.calls.filter(([p]) => p === realpathSync(wfPath()))).toHaveLength(1);
      expect(validate).toHaveBeenCalledTimes(1);
      // Released from the parsed-XML cache after the last user.
      expect(cache?.has(wfPath())).toBe(false);
    });

    it('keeps a shared entry cached until the last user finishes, then drops it', async () => {
      writeWorkflow(1);
      install();
      await scan(counted());
      expect(calls.map(c => c.before)).toEqual([false, true]);
      // After the first user it is still cached; the second user still finds it.
      expect(calls[0].after).toBe(true);
      expect(calls[1].after).toBe(true);
      expect(cache?.has(wfPath())).toBe(false);
    });

    it('keeps the entry through every earlier user when three share it', async () => {
      writeWorkflow(2);
      install();
      await scan(counted());
      expect(calls).toHaveLength(3);
      expect(calls.map(c => c.before)).toEqual([false, true, true]);
      expect(cache?.has(wfPath())).toBe(false);
    });

    it('does not retain a path used by only one extractor', async () => {
      writeWorkflow(0);
      install();
      const readFile = counted();
      await scan(readFile);
      expect(calls).toHaveLength(1);
      expect(calls[0].after).toBe(false);
      expect(readFile.mock.calls.filter(([p]) => p === realpathSync(wfPath()))).toHaveLength(1);
      expect(cache?.has(wfPath())).toBe(false);
    });

    it('still releases the shared entry after an abort mid-scan, without throwing', async () => {
      writeWorkflow(2);
      install();
      const ac = new AbortController();
      onCall = index => {
        if (index === 0) ac.abort();
      };
      await expect(scan(counted(), ac.signal)).resolves.toBeDefined();
      // Only the first component ran; the aborted ones still gave back their references.
      expect(calls).toHaveLength(1);
      expect(calls[0].after).toBe(true);
      expect(cache?.has(wfPath())).toBe(false);
    });

    it('releases the shared entry for the others when one extractor throws', async () => {
      writeWorkflow(1);
      install();
      onCall = index => {
        if (index === 0) throw new Error('boom');
      };
      await expect(scan(counted())).resolves.toBeDefined();
      expect(calls).toHaveLength(2);
      expect(calls[1].before).toBe(true);
      expect(cache?.has(wfPath())).toBe(false);
    });
  });

  it('builds a virtual tree when the host provides listFiles', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const spy = jest.spyOn(ComponentSet, 'fromSource');
    const listFiles = jest.fn(async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')]);
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }));
    expect(listFiles).toHaveBeenCalledWith([join(root, 'force-app')], MAX_SCAN_FILES + 1);
    expect(spy.mock.calls[0][0]).toEqual(expect.objectContaining({ tree: expect.anything() }));
    expect(usage.customObjects).toEqual(['car__c']);
  });

  it('warns and returns an empty usage when listFiles rejects', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const listFiles = jest.fn(async () => {
      throw new Error('walk failed');
    });
    const spy = jest.spyOn(ComponentSet, 'fromSource');
    const l = logger();
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }), l);
    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('walk failed'));
    expect(spy).not.toHaveBeenCalled();
    expect(usage.customObjects).toEqual([]);
    expect(usage.standardObjects).toEqual([]);
  });

  it('warns and returns an empty usage, without throwing, when the host has no listFiles', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const spy = jest.spyOn(ComponentSet, 'fromSource');
    const l = logger();
    const usage = await scanProjectUsage(
      [join(root, 'force-app')],
      createNodeProjectFiles({ listFiles: undefined }),
      l
    );
    expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('listFiles'));
    expect(spy).not.toHaveBeenCalled();
    expect(usage.customObjects).toEqual([]);
  });

  it('returns early when the signal aborts while listFiles is running', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const ac = new AbortController();
    const listFiles = jest.fn(async () => {
      ac.abort();
      return [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')];
    });
    const spy = jest.spyOn(ComponentSet, 'fromSource');
    const usage = await scanProjectUsage(
      [join(root, 'force-app')],
      createNodeProjectFiles({ listFiles }),
      undefined,
      ac.signal
    );
    expect(spy).not.toHaveBeenCalled();
    expect(usage.customObjects).toEqual([]);
  });

  it('drops an orphan -meta.xml (content file filtered out) instead of losing the scan', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    write('force-app/classes/Gone.cls-meta.xml', '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"/>');
    const listFiles = jest.fn(async () => [
      join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml'),
      join(root, 'force-app/classes/Gone.cls-meta.xml')
    ]);
    const l = logger();
    const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }), l);
    expect(usage.customObjects).toEqual(['car__c']);
    expect(l.debug).toHaveBeenCalledWith(expect.stringContaining('no content file'));
    expect(l.warn).not.toHaveBeenCalled();
  });

  describe.each([
    ['email', 'email/Folder/T.email-meta.xml'],
    ['document', 'documents/Folder/D.document-meta.xml'],
    ['asset', 'contentassets/A.asset-meta.xml'],
    ['site', 'sites/S.site-meta.xml'],
    ['unknown type', 'widgets/W.widget-meta.xml']
  ])('orphan %s meta file', (_label, rel) => {
    it('costs only its own directory, not the scan', async () => {
      write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
      write('force-app/flows/F.flow-meta.xml', `<Flow ${NS}><start><object>Case</object></start></Flow>`);
      write(`force-app/${rel}`, `<Orphan ${NS}/>`);
      // The unknown type has nothing for SDR to reject, so make SDR throw on it like it does for the real orphans.
      const orig = ComponentSet.fromSource.bind(ComponentSet);
      jest.spyOn(ComponentSet, 'fromSource').mockImplementation((input: any) => {
        const tree = input.tree;
        if (tree?.exists(join(root, `force-app/${rel}`))) throw new Error('orphan boom');
        return orig(input);
      });
      const listFiles = async () => [
        join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml'),
        join(root, 'force-app/flows/F.flow-meta.xml'),
        join(root, `force-app/${rel}`)
      ];
      const l = logger();
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }), l);
      expect(usage.customObjects).toEqual(['car__c']);
      expect(usage.standardObjects).toEqual(['case']);
      expect(l.warn).toHaveBeenCalledWith(expect.stringContaining(dirname(join(root, `force-app/${rel}`))));
    });
  });

  it('retries per source root: one bad root does not cost the other', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    write('other/widgets/W.widget-meta.xml', `<Orphan ${NS}/>`);
    const bad = join(root, 'other/widgets/W.widget-meta.xml');
    const orig = ComponentSet.fromSource.bind(ComponentSet);
    jest.spyOn(ComponentSet, 'fromSource').mockImplementation((input: any) => {
      if (input.tree?.exists(bad)) throw new Error('orphan boom');
      return orig(input);
    });
    const listFiles = async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml'), bad];
    const usage = await scanProjectUsage(
      [join(root, 'force-app'), join(root, 'other')],
      createNodeProjectFiles({ listFiles }),
      logger()
    );
    expect(usage.customObjects).toEqual(['car__c']);
  });

  it('still scans when one root has no listed files', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    mkdirSync(join(root, 'empty-app'), { recursive: true });
    const listFiles = async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')];
    const l = logger();
    const usage = await scanProjectUsage(
      [join(root, 'force-app'), join(root, 'empty-app')],
      createNodeProjectFiles({ listFiles }),
      l
    );
    expect(usage.customObjects).toEqual(['car__c']);
    expect(l.warn).not.toHaveBeenCalled();
    expect(l.debug).toHaveBeenCalledWith(expect.stringContaining(join(root, 'empty-app')));
  });

  it('matches roots to listed files by path, not by string prefix', async () => {
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    mkdirSync(join(root, 'force-app-other'), { recursive: true });
    const l = logger();
    const usage = await scanProjectUsage(
      [join(root, 'force-app'), join(root, 'force-app-other')],
      createNodeProjectFiles({
        listFiles: async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')]
      }),
      l
    );
    expect(usage.customObjects).toEqual(['car__c']);
    // The sibling root shares a string prefix with force-app but holds no listed file.
    expect(l.debug).toHaveBeenCalledWith(expect.stringContaining('force-app-other'));
  });

  it('returns an empty usage without throwing when every root has no listed files', async () => {
    mkdirSync(join(root, 'force-app'), { recursive: true });
    mkdirSync(join(root, 'empty-app'), { recursive: true });
    const spy = jest.spyOn(ComponentSet, 'fromSource');
    const l = logger();
    const usage = await scanProjectUsage(
      [join(root, 'force-app'), join(root, 'empty-app')],
      createNodeProjectFiles({ listFiles: async () => [] }),
      l
    );
    expect(usage.customObjects).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(l.warn).not.toHaveBeenCalled();
  });

  it('warns and returns an empty usage when fromSource throws', async () => {
    jest.spyOn(ComponentSet, 'fromSource').mockImplementation(() => {
      throw new Error('boom');
    });
    write('force-app/objects/Car__c/Car__c.object-meta.xml', `<CustomObject ${NS}/>`);
    const l = logger();
    const usage = await scanProjectUsage(
      [join(root, 'force-app')],
      createNodeProjectFiles({
        listFiles: async () => [join(root, 'force-app/objects/Car__c/Car__c.object-meta.xml')]
      }),
      l
    );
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
      const waiting: Array<() => void> = [];
      // Reads finish newest-first, the reverse of the order they started in.
      const reversed = createNodeProjectFiles({
        readFile: p => new Promise<string>(r => waiting.push(() => r(base.readFile!(p))))
      });
      const a = await scanProjectUsage([join(root, 'force-app')], base);
      let done = false;
      const pending = scanProjectUsage([join(root, 'force-app')], reversed).finally(() => {
        done = true;
      });
      while (!done) {
        await new Promise(r => setImmediate(r));
        while (waiting.length > 0) waiting.pop()!();
      }
      const b = await pending;
      expect(b).toEqual(a);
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
        await Promise.resolve();
        return '';
      };
      await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }), undefined, ac.signal);
      expect(reads).toBeLessThan(60);
    });

    it('does not queue every component: an abort early on stops later waves', async () => {
      for (let i = 0; i < 300; i++) {
        write(`force-app/classes/C${i}.cls`, 'public class C {}');
        write(`force-app/classes/C${i}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      }
      const ac = new AbortController();
      let reads = 0;
      const readFile = async (): Promise<string> => {
        if (++reads === 3) ac.abort();
        await Promise.resolve();
        return '';
      };
      await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }), undefined, ac.signal);
      expect(reads).toBeLessThan(40);
    });

    describe('time budget', () => {
      const writeClasses = (n: number): void => {
        for (let i = 0; i < n; i++) {
          write(`force-app/classes/C${i}.cls`, `public class C${i} { void f(){ x = [SELECT Name FROM Obj${i}__c]; } }`);
          write(`force-app/classes/C${i}.cls-meta.xml`, `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
        }
      };
      const fakeLogger = (): any => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
      let now: number;
      beforeEach(() => {
        now = 1_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
      });
      afterEach(() => jest.restoreAllMocks());

      it('stops reading, keeps what it has and warns once when the budget runs out', async () => {
        writeClasses(300);
        const base = createNodeProjectFiles();
        let reads = 0;
        // Each class read takes 1 s of wall clock.
        const readFile = async (p: string): Promise<string> => {
          reads++;
          const text = await base.readFile!(p);
          now += 1000;
          return text;
        };
        const log = fakeLogger();
        const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ readFile }), log);
        expect(SCAN_TIME_BUDGET_MS).toBe(5_000);
        // 5 s of budget at 1 s a read, plus the reads already in flight (MAX_CONCURRENT_READS).
        expect(reads).toBeLessThan(5 + 16 + 1);
        expect(usage.customObjects.length).toBeGreaterThan(0);
        expect(usage.customObjects.length).toBeLessThan(300);
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/time budget.*of 300/));
        expect(usage.truncated).toBe(true);
      });

      it('starts the budget after file listing: a slow listing does not cut the scan', async () => {
        writeClasses(20);
        const base = createNodeProjectFiles();
        const listFiles = async (roots: string[], limit?: number): Promise<string[]> => {
          now += 10 * SCAN_TIME_BUDGET_MS;
          return base.listFiles!(roots, limit);
        };
        const log = fakeLogger();
        const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles({ listFiles }), log);
        expect(usage.customObjects).toHaveLength(20);
        expect(usage.truncated).toBe(false);
        expect(log.warn).not.toHaveBeenCalled();
      });

      it('scans everything and does not warn when under budget', async () => {
        writeClasses(20);
        const log = fakeLogger();
        const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles(), log);
        expect(usage.customObjects).toHaveLength(20);
        expect(usage.truncated).toBe(false);
        expect(log.warn).not.toHaveBeenCalled();
      });
    });

    it('counts how often source names each object, never from Profile or PermissionSet', async () => {
      write(
        'force-app/classes/C.cls',
        'public class C { void f(){ a = [SELECT Name FROM Real__c]; b = [SELECT Id FROM Real__c]; c = [SELECT Id FROM Account]; } }'
      );
      write('force-app/classes/C.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      write(
        'force-app/permissionsets/P.permissionset-meta.xml',
        `<PermissionSet ${NS}><objectPermissions><object>Real__c</object></objectPermissions><objectPermissions><object>Contact</object></objectPermissions></PermissionSet>`
      );
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
      expect(usage.objectUseCounts.get('real__c')).toBeGreaterThanOrEqual(2);
      expect(usage.objectUseCounts.get('real__c')).toBeGreaterThan(usage.objectUseCounts.get('account') ?? 0);
      expect(usage.objectUseCounts.get('account')).toBeGreaterThanOrEqual(1);
      expect(usage.objectUseCounts.has('contact')).toBe(false);
      expect([...usage.objectUseCounts.keys()].sort()).toEqual(['account', 'real__c']);
    });

    it('counts @IsTest classes as no usage', async () => {
      write('force-app/classes/T.cls', '@IsTest public class T { void f(){ insert new Ghost__c(Foo__c = 1); } }');
      write('force-app/classes/T.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      write('force-app/classes/C.cls', 'public class C { void f(){ x = [SELECT Name FROM Real__c]; } }');
      write('force-app/classes/C.cls-meta.xml', `<ApexClass ${NS}><apiVersion>62.0</apiVersion></ApexClass>`);
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
      expect(usage.customObjects).toEqual(['real__c']);
    });

    it('collects local validation rules per object, from the path', async () => {
      write(
        'force-app/main/default/objects/Account/validationRules/Big.validationRule-meta.xml',
        `<?xml version="1.0"?><ValidationRule ${NS}><fullName>Big</fullName><active>false</active><errorConditionFormula>AnnualRevenue &gt; 1</errorConditionFormula><errorDisplayField>Tier__c</errorDisplayField><errorMessage>x</errorMessage></ValidationRule>`
      );
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
      expect(usage.validationRules.get('account')).toEqual([
        { active: false, errorConditionFormula: 'AnnualRevenue > 1', errorDisplayField: 'Tier__c' }
      ]);
    });
  }
});

// String fixtures only: these helpers must not depend on the platform's node:path.
describe('seed scan path helpers (host-native paths, either separator)', () => {
  describe('isObjectFile', () => {
    it.each([
      'force-app/main/default/objects/Foo__c/fields/Bar__c.field-meta.xml',
      'C:\\p\\force-app\\objects\\Foo__c\\Foo__c.object-meta.xml',
      'C:\\p/objects\\Foo__c\\fields/Bar__c.field-meta.xml',
      'force-app/objects/Foo__c.object'
    ])('ranks %s first', f => {
      expect(isObjectFile(f)).toBe(true);
    });

    it.each([
      'a/objects/foo/b.cls',
      'a\\objects\\foo\\b.cls',
      'force-app/lwc/objects/x/x.js',
      'force-app/objects/Foo__c/Foo__c.object-meta.xml.bak',
      'force-app/objects/Foo__c/listViews/All.listView-meta.xml'
    ])('does not rank %s first', f => {
      expect(isObjectFile(f)).toBe(false);
    });
  });

  describe('dropOrphanMeta', () => {
    it('keeps a -meta.xml whose content file is listed and drops one whose content file is gone (backslashes)', () => {
      const files = [
        'C:\\p\\classes\\Keep.cls',
        'C:\\p\\classes\\Keep.cls-meta.xml',
        'C:\\p\\classes\\Gone.cls-meta.xml'
      ];
      expect(dropOrphanMeta(files)).toEqual(files.slice(0, 2));
    });

    it('matches a content file and its meta file even when their separators differ', () => {
      const files = ['C:\\p\\classes/Mix.cls', 'C:\\p\\classes\\Mix.cls-meta.xml'];
      expect(dropOrphanMeta(files)).toEqual(files);
    });

    it('keeps a static resource whose content is a file or a folder, drops one with no content (backslashes)', () => {
      const files = [
        'C:\\p\\staticresources\\File.resource-meta.xml',
        'C:\\p\\staticresources\\File.zip',
        'C:\\p\\staticresources\\Dir.resource-meta.xml',
        'C:\\p\\staticresources\\Dir\\inner\\a.txt',
        'C:\\p\\staticresources\\None.resource-meta.xml'
      ];
      expect(dropOrphanMeta(files)).toEqual(files.slice(0, 4));
    });

    it('works with forward slashes too', () => {
      const files = ['/p/classes/Keep.cls', '/p/classes/Keep.cls-meta.xml', '/p/classes/Gone.cls-meta.xml'];
      expect(dropOrphanMeta(files)).toEqual(files.slice(0, 2));
    });
  });

  describe('resolveDir', () => {
    afterEach(() => jest.restoreAllMocks());

    it('splits by sub-directory on either separator and hands the host its own paths back', () => {
      jest.spyOn(ComponentSet, 'fromSource').mockImplementation(() => {
        throw new Error('boom');
      });
      const warn = jest.fn();
      const logger: any = { debug: jest.fn(), info: jest.fn(), warn, error: jest.fn() };
      const files = ['C:\\p\\a\\x.txt', 'C:\\p/b/y.txt'];
      expect(resolveDir('C:\\p', files, logger, new Error('first'))).toEqual([]);
      // Each leaf directory is named exactly as the host spelled it: no normalizing, no platform separator.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipping C:\\p\\a '));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipping C:\\p/b '));
    });
  });
});

describe('scanProjectUsage components', () => {
  it('maps triggers, flows and classes to the objects they run on', async () => {
    const root = mkdtempSync(join(tmpdir(), 'seed-usage-comp-'));
    try {
      const base = join(root, 'force-app/main/default');
      mkdirSync(join(base, 'triggers'), { recursive: true });
      mkdirSync(join(base, 'flows'), { recursive: true });
      mkdirSync(join(base, 'classes'), { recursive: true });
      writeFileSync(join(base, 'triggers/CarTrigger.trigger'), 'trigger CarTrigger on Car__c (before insert) {}');
      writeFileSync(
        join(base, 'triggers/CarTrigger.trigger-meta.xml'),
        `<?xml version="1.0"?><ApexTrigger ${NS}><apiVersion>62.0</apiVersion><status>Active</status></ApexTrigger>`
      );
      writeFileSync(
        join(base, 'flows/Upd.flow-meta.xml'),
        `<?xml version="1.0"?><Flow ${NS}><label>Upd  Lead Flow</label><processLabel>Upd Process</processLabel><start><object>Lead</object><triggerType>RecordAfterSave</triggerType></start></Flow>`
      );
      writeFileSync(
        join(base, 'classes/Svc.cls'),
        'public class Svc { List<Account> a = [SELECT Name FROM Account]; }'
      );
      writeFileSync(
        join(base, 'classes/Svc.cls-meta.xml'),
        `<?xml version="1.0"?><ApexClass ${NS}><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>`
      );
      const usage = await scanProjectUsage([join(root, 'force-app')], createNodeProjectFiles());
      expect(usage.components.get('cartrigger')).toEqual(new Set(['car__c']));
      expect(usage.components.get('upd')).toEqual(new Set(['lead']));
      expect(usage.components.get('svc')).toEqual(new Set(['account']));
      expect(usage.componentKinds).toEqual(
        new Map([
          ['cartrigger', 'trigger'],
          ['upd', 'flow']
        ])
      );
      expect(usage.flowLabels.get('upd lead flow')).toEqual(new Set(['upd']));
      expect(usage.flowLabels.get('upd process')).toEqual(new Set(['upd']));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
