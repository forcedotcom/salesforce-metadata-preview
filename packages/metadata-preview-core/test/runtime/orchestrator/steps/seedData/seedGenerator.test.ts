import {
  createFaker,
  createPersona,
  fakeRecord,
  fakeValue,
  generateSeedRecords,
  resolveFakerLocale,
  SEED_EMAIL_DOMAIN,
  SEED_URL_HOST
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator';
import { SeedField, SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

const field = (overrides: Partial<SeedField> & Pick<SeedField, 'name' | 'kind'>): SeedField => ({
  label: overrides.name,
  required: false,
  ...overrides
});

const obj = (name: string, fields: SeedField[] = [], label = name): SeedObject => ({
  name,
  label,
  fields,
  references: []
});

describe('resolveFakerLocale', () => {
  it.each([undefined, '', 'en_US', 'en_GB', 'de_DE', 'ja_JP', 'pt_BR', 'fr-CA', 'xx_YY'])(
    '%p falls back to en_US until localization lands',
    input => {
      expect(resolveFakerLocale(input)).toBe('en_US');
    }
  );
});

describe('generateSeedRecords', () => {
  const vendor = obj('Vendor__c', [
    field({ name: 'Name', kind: 'string', required: true, length: 80 }),
    field({ name: 'Email__c', kind: 'email', length: 80 }),
    field({ name: 'Status__c', kind: 'picklist', required: true, picklistValues: ['Active', 'Inactive'] }),
    field({ name: 'Tags__c', kind: 'multipicklist', picklistValues: ['A', 'B', 'C'] }),
    field({ name: 'Price__c', kind: 'currency', precision: 5, scale: 2 }),
    field({ name: 'Joined__c', kind: 'date' }),
    field({ name: 'Active__c', kind: 'boolean' })
  ]);
  const counts = (n: number) => new Map([['Vendor__c', n]]);

  it('makes the asked count of records with values drawn from the metadata', () => {
    const records = generateSeedRecords([vendor], counts(40), createStubLogger(), { seed: 1 }).get('Vendor__c')!;
    expect(records).toHaveLength(40);
    // Optionals are blank ~10% of the time: per-record checks only when present, plus a
    // whole-sample check (fixed seed) that each kind of optional value shows up at least once.
    expect(records.some(r => r.Price__c !== undefined)).toBe(true);
    expect(records.some(r => r.Email__c !== undefined)).toBe(true);
    for (const r of records) {
      expect(['Active', 'Inactive']).toContain(r.Status__c);
      if (r.Price__c !== undefined) expect(Math.abs(r.Price__c as number)).toBeLessThan(1000);
      if (r.Email__c !== undefined) expect(r.Email__c).toMatch(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
    }
  });

  it('never writes lookups: the writer wires them', () => {
    const car = { ...obj('Car__c', [field({ name: 'Name', kind: 'string', required: true })]) };
    car.references = [{ field: 'Dealer__c', target: 'Dealer__c', required: true }];
    const [record] = generateSeedRecords([car], new Map([['Car__c', 1]]), createStubLogger(), { seed: 2 }).get(
      'Car__c'
    )!;
    expect(Object.keys(record)).toEqual(['Name']);
  });

  it('is repeatable with a seed', () => {
    const run = () => generateSeedRecords([vendor], counts(3), createStubLogger(), { seed: 7 }).get('Vendor__c');
    expect(run()).toEqual(run());
  });

  it('gives the same output for a seed at different clock times', () => {
    const dated = obj('Dated__c', [
      field({ name: 'Joined__c', kind: 'date' }),
      field({ name: 'Seen__c', kind: 'datetime' }),
      field({ name: 'BirthDate__c', kind: 'date' }),
      field({ name: 'At__c', kind: 'time' })
    ]);
    const run = () => generateSeedRecords([dated], new Map([['Dated__c', 5]]), createStubLogger(), { seed: 11 });
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2030-03-04T05:06:07.000Z'));
      const first = run();
      jest.setSystemTime(new Date('2040-09-10T11:12:13.000Z'));
      expect(run()).toEqual(first);
    } finally {
      jest.useRealTimers();
    }
  });

  it('follows the real clock when unseeded', () => {
    const dated = obj('Dated__c', [field({ name: 'Joined__c', kind: 'date', required: true })]);
    const year = () =>
      new Date(
        String(
          generateSeedRecords([dated], new Map([['Dated__c', 1]]), createStubLogger()).get('Dated__c')![0].Joined__c
        )
      ).getUTCFullYear();
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2060-06-01T00:00:00.000Z'));
      expect(year()).toBeGreaterThanOrEqual(2058);
    } finally {
      jest.useRealTimers();
    }
  });

  it('skips objects with no count', () => {
    expect(generateSeedRecords([vendor], new Map(), createStubLogger()).get('Vendor__c')).toEqual([]);
  });

  it('falls back to English names for any user locale until localization lands', () => {
    const contact = obj('Contact', [field({ name: 'LastName', kind: 'string', required: true })]);
    const ja = generateSeedRecords([contact], new Map([['Contact', 20]]), createStubLogger(), {
      seed: 5,
      locale: 'ja_JP'
    }).get('Contact')!;
    expect(ja.every(r => /^[\x20-\x7e]+$/.test(String(r.LastName)))).toBe(true);
  });
});

describe('fakeValue', () => {
  const faker = createFaker(3);

  it('picks a Name from the standard object API name', () => {
    const name = field({ name: 'Name', kind: 'string' });
    expect(String(fakeValue(faker, name, obj('Account')))).not.toContain('Account');
    expect(String(fakeValue(faker, name, obj('Widget__c', [], 'Widget')))).toMatch(/^Widget /);
  });

  it("keeps one record's person and company consistent across fields", () => {
    const persona = createPersona(faker);
    const contact = obj('Contact');
    const value = (f: SeedField) => String(fakeValue(faker, f, contact, persona));
    expect(value(field({ name: 'FirstName', kind: 'string' }))).toBe(persona.firstName);
    expect(value(field({ name: 'LastName', kind: 'string' }))).toBe(persona.lastName);
    expect(value(field({ name: 'Name', kind: 'string' }))).toBe(`${persona.firstName} ${persona.lastName}`);
    expect(value(field({ name: 'Company__c', kind: 'string' }))).toBe(persona.company);
  });

  it('drives standard fields by API name, with or without an address prefix', () => {
    const account = obj('Account');
    const persona = createPersona(faker);
    expect(String(fakeValue(faker, field({ name: 'BillingCity', kind: 'string' }), account, persona))).toBeTruthy();
    expect(String(fakeValue(faker, field({ name: 'BillingPostalCode', kind: 'string' }), account, persona))).toMatch(
      /\d/
    );
  });

  it('works with non-English labels and API names, using type and limits', () => {
    const o = obj('Fahrzeug__c', [], 'Fahrzeug');
    // Unknown (German) API names: no keyword matches, so metadata decides.
    expect(
      String(fakeValue(faker, field({ name: 'Kennzeichen__c', kind: 'string', unique: true, label: 'Kennzeichen' }), o))
    ).toMatch(/^[A-Z0-9]{8}$/);
    expect(String(fakeValue(faker, field({ name: 'Kurz__c', kind: 'string', length: 4, label: 'Kürzel' }), o))).toMatch(
      /^[A-Z0-9]{8}$/
    );
    const farbe = field({ name: 'Farbe__c', kind: 'picklist', picklistValues: ['Rot', 'Blau'], label: 'Farbe' });
    expect(['Rot', 'Blau']).toContain(fakeValue(faker, farbe, o));
    const preis = fakeValue(
      faker,
      field({ name: 'Preis__c', kind: 'currency', precision: 8, scale: 2, label: 'Preis' }),
      o
    ) as number;
    expect(preis).toBeGreaterThanOrEqual(100);
    const gedanke = fakeValue(faker, field({ name: 'Beschreibung__c', kind: 'textarea', label: 'Beschreibung' }), o);
    expect(String(gedanke).length).toBeGreaterThan(5);
  });

  it('standard field names are language-neutral: Japanese label, standard API name', () => {
    const f = field({ name: 'Email', kind: 'email', label: 'メール' });
    expect(String(fakeValue(faker, f, obj('Contact')))).toMatch(/@/);
    const city = field({ name: 'ShippingCity', kind: 'string', label: '市区町村' });
    expect(String(fakeValue(faker, city, obj('Account')))).toBeTruthy();
  });

  it('keeps numbers inside the digits the field allows', () => {
    const tiny = field({ name: 'Score__c', kind: 'double', precision: 3, scale: 2 });
    for (let i = 0; i < 20; i++) expect(Math.abs(fakeValue(faker, tiny, obj('X')) as number)).toBeLessThan(10);
  });

  it('draws at most 6 decimals, even for wide-scale fields', () => {
    const wide = field({ name: 'Ratio__c', kind: 'double', precision: 18, scale: 15 });
    for (let i = 0; i < 20; i++) {
      const decimals = String(fakeValue(faker, wide, obj('X'))).split('.')[1] ?? '';
      expect(decimals.length).toBeLessThanOrEqual(6);
    }
  });

  it('geolocation parts get coordinates in range; rich text gets HTML', () => {
    const lat = field({ name: 'Spot__Latitude__s', kind: 'double', precision: 18, scale: 15 });
    for (let i = 0; i < 50; i++) expect(Math.abs(fakeValue(faker, lat, obj('X')) as number)).toBeLessThanOrEqual(90);
    const rich = field({ name: 'Notes__c', kind: 'textarea', richText: true });
    expect(String(fakeValue(faker, rich, obj('X')))).toMatch(/^<p>.+<\/p>$/);
  });

  it('leaves a picklist with no values empty', () => {
    expect(fakeValue(faker, field({ name: 'P__c', kind: 'picklist' }), obj('X'))).toBeUndefined();
  });
});

describe('generateSeedRecords sanitizing', () => {
  it('gives fewer records when a unique field keeps colliding', () => {
    const tiny = obj('Tiny__c', [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'Code__c', kind: 'picklist', required: true, unique: true, picklistValues: ['X', 'Y'] })
    ]);
    const records = generateSeedRecords([tiny], new Map([['Tiny__c', 5]]), createStubLogger(), { seed: 3 }).get(
      'Tiny__c'
    )!;
    expect(records.length).toBeLessThanOrEqual(2);
    expect(new Set(records.map(r => r.Code__c)).size).toBe(records.length);
  });

  it('trims text to the field length', () => {
    const o = obj('T__c', [field({ name: 'Name', kind: 'string', required: true, length: 5 })]);
    const records = generateSeedRecords([o], new Map([['T__c', 5]]), createStubLogger(), { seed: 4 }).get('T__c')!;
    for (const r of records) expect(String(r.Name).length).toBeLessThanOrEqual(5);
  });

  it('keeps records for required and optional Number(5,5) fields', () => {
    const o = obj('Ratio__c', [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'Req__c', kind: 'double', required: true, precision: 5, scale: 5 }),
      field({ name: 'Opt__c', kind: 'double', precision: 5, scale: 5 })
    ]);
    // Optional fields may be blank by design; only check them when present, and require
    // that some were generated across the whole sample (fixed seeds).
    let optionalSeen = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const shortfalls: number[] = [];
      const records = generateSeedRecords([o], new Map([['Ratio__c', 25]]), createStubLogger(), {
        seed,
        onShortfall: (_n, _req, produced) => shortfalls.push(produced)
      }).get('Ratio__c')!;
      expect(shortfalls).toEqual([]);
      expect(records).toHaveLength(25);
      for (const r of records) {
        expect(r.Req__c).toBeGreaterThanOrEqual(0);
        expect(r.Req__c).toBeLessThan(1);
        if (r.Opt__c === undefined) continue;
        optionalSeen++;
        expect(r.Opt__c).toBeGreaterThanOrEqual(0);
        expect(r.Opt__c).toBeLessThan(1);
      }
    }
    expect(optionalSeen).toBeGreaterThan(0);
  });

  it('generates varied fractions for Number(5,5)', () => {
    const o = obj('Frac__c', [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'Req__c', kind: 'double', required: true, precision: 5, scale: 5 })
    ]);
    const run = (): number[] =>
      generateSeedRecords([o], new Map([['Frac__c', 20]]), createStubLogger(), { seed: 9 })
        .get('Frac__c')!
        .map(r => r.Req__c as number);
    const values = run();
    expect(new Set(values).size).toBeGreaterThan(10);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      expect(String(v).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(5);
    }
    expect(run()).toEqual(values);
  });
});

describe('fakeValue branches', () => {
  const faker = createFaker(11);
  const persona = createPersona(faker);
  const text = (name: string, extra: Partial<SeedField> = {}, object = obj('X__c')): string =>
    String(fakeValue(faker, field({ name, kind: 'string', ...extra }), object, persona));
  const num = (name: string, extra: Partial<SeedField> = {}): number =>
    fakeValue(faker, field({ name, kind: 'double', precision: 18, scale: 0, ...extra }), obj('X__c')) as number;

  const nameOf = (object: string, label: string): string =>
    String(fakeValue(faker, field({ name: 'Name', kind: 'string' }), obj(object, [], label), persona));
  const fullPersonName = (): string => `${persona.firstName} ${persona.lastName}`;

  describe('Name by object', () => {
    it.each([
      ['Account', () => persona.company],
      ['Contact', fullPersonName],
      ['Lead', fullPersonName],
      ['User', fullPersonName]
    ])('standard object %s', (object, expected) => {
      expect(nameOf(object, object)).toBe(expected());
    });

    it('standard Product2, Opportunity, Quote, Campaign, Location', () => {
      expect(nameOf('Product2', 'Product').length).toBeGreaterThan(0);
      expect(nameOf('Opportunity', 'Opportunity').startsWith(`${persona.company} - `)).toBe(true);
      expect(nameOf('Quote', 'Quote').startsWith(`${persona.company} - `)).toBe(true);
      // Campaign is event-style, not "Company - Product".
      const campaign = nameOf('Campaign', 'Campaign');
      expect(campaign.endsWith(' Campaign')).toBe(true);
      expect(campaign.startsWith(`${persona.company} - `)).toBe(false);
      expect(nameOf('Location', 'Location').endsWith(' Location')).toBe(true);
    });

    it.each(['Case', 'Task', 'Event', 'Contract', 'Order', 'Unknown'])(
      'standard object %s has no Name hint and gets a generic name',
      object => {
        expect(nameOf(object, object)).toMatch(new RegExp(`^${object} \\w+ \\d{1,3}$`));
      }
    );

    it.each([
      ['Vendor__c', 'Vendor', 'company'],
      ['Patient__c', 'Patient', 'person'],
      ['Student__c', 'Student', 'person'],
      ['Gadget__c', 'Device', 'product'],
      ['Widget__c', 'Widget', 'generic'],
      ['Deal__c', 'Deal', 'deal'],
      ['Invoice__c', 'Invoice', 'reference'],
      ['Ticket__c', 'Ticket', 'subject'],
      ['Project__c', 'Project', 'project'],
      ['Webinar__c', 'Webinar', 'event'],
      ['Warehouse__c', 'Warehouse', 'place'],
      ['Parcel__c', 'Parcel', 'address'],
      ['Fleet__c', 'Fleet', 'vehicle'],
      ['Article__c', 'Article', 'title'],
      ['npsp__Donor__c', 'Donor', 'person'],
      ['Thing__c', 'Thing', 'generic']
    ])('custom object %s (%s) -> %s', (name, label, kind) => {
      const value = nameOf(name, label);
      expect(value.length).toBeGreaterThan(0);
      if (kind === 'company') expect(value).toBe(persona.company);
      if (kind === 'person') expect(value).toBe(fullPersonName());
      if (kind === 'deal') expect(value.startsWith(`${persona.company} - `)).toBe(true);
      if (kind === 'reference') expect(value).toMatch(/^Invoice \d{6}$/);
      if (kind === 'event') expect(value.endsWith(' Webinar')).toBe(true);
      if (kind === 'place') expect(value.endsWith(' Warehouse')).toBe(true);
      if (kind === 'address') expect(value).toMatch(/^\d+ \S+/);
      if (kind === 'vehicle') expect(value).toMatch(/^\S+( \S+)+$/);
      if (kind === 'title') expect(value).toMatch(/^\S+( \S+){2,}$/);
      if (kind === 'generic') expect(value).toMatch(new RegExp(`^${label} \\w+ \\d{1,3}$`));
      if (kind === 'project') expect(value).toMatch(/^[A-Z]\w* \w+/);
    });

    it('takes the label when the API name has no keyword', () => {
      expect(nameOf('X1__c', 'Supplier')).toBe(persona.company);
    });

    it('real-estate words are not special', () => {
      for (const [name, label] of [
        ['Broker__c', 'Broker'],
        ['Listing__c', 'Listing'],
        ['Property__c', 'Property'],
        ['Tenant__c', 'Tenant']
      ]) {
        expect(nameOf(name, label)).toMatch(new RegExp(`^${label} \\w+ \\d{1,3}$`));
      }
    });

    it.each([
      ['Showcase__c', 'Showcase'],
      ['Fahrzeug__c', 'Fahrzeug'],
      ['Leader__c', 'Leader'],
      ['Capacity__c', 'Capacity'],
      ['History__c', 'History'],
      ['Embedded__c', 'Embedded']
    ])('whole words only: %s falls through to generic', (name, label) => {
      expect(nameOf(name, label)).toMatch(new RegExp(`^${label} \\w+ \\d{1,3}$`));
    });

    it('numbers a reference with a zero-padded 6 digit number', () => {
      for (const label of ['Order', 'Payment', 'Claim', 'Policy', 'Subscription']) {
        expect(nameOf(`${label}__c`, label)).toMatch(new RegExp(`^${label} \\d{6}$`));
      }
    });
  });

  describe('text by API name', () => {
    it.each([
      ['FirstName__c', () => persona.firstName],
      ['Given_Name__c', () => persona.firstName],
      ['Last_Name__c', () => persona.lastName],
      ['Surname__c', () => persona.lastName],
      ['OwnerName__c', fullPersonName],
      ['Owner_Name__c', fullPersonName],
      ['Contact_Name__c', fullPersonName],
      ['Full_Name__c', fullPersonName],
      ['Employer__c', () => persona.company],
      ['Company_Name__c', () => persona.company],
      ['Vendor_Name__c', () => persona.company],
      ['npsp__Company__c', () => persona.company],
      ['CompanyName', () => persona.company],
      ['FirstName', () => persona.firstName],
      ['LastName', () => persona.lastName]
    ])('%s', (name, expected) => {
      expect(text(name)).toBe(expected());
    });

    it('Product_Name__c makes a product name', () => {
      expect(text('Product_Name__c').length).toBeGreaterThan(0);
      expect(text('Product_Name__c')).not.toBe(persona.company);
    });

    it.each([
      ['Street__c', /\d/],
      ['Home_Address__c', /\d/],
      ['Zip__c', /\d/],
      ['BillingPostalCode', /\d/],
      ['Sku__c', /^[A-Z0-9]{8}$/],
      ['Account_Number__c', /^[A-Z0-9]{8}$/],
      ['Account_Id__c', /^[A-Z0-9]{8}$/],
      ['AccountNumber', /^[A-Z0-9]{8}$/],
      ['Logo__c', /^https:\/\/www\.example\.com\/[a-z0-9]{8}\.png$/],
      ['Avatar__c', /^https:\/\/www\.example\.com\/[a-z0-9]{8}\.png$/],
      ['Username__c', /^\S+$/],
      ['Alias', /^\S+$/],
      ['Domain__c', /\./],
      ['Iban__c', /^[A-Z]{2}\d\d/],
      ['Routing_Number__c', /^\d{9}$/],
      ['Swift__c', /^[A-Z0-9]{8,11}$/],
      ['Currency_Code__c', /^[A-Z]{3}$/],
      ['Vin__c', /^[A-Z0-9]{17}$/]
    ])('%s -> pattern', (name, pattern) => {
      expect(text(name)).toMatch(pattern);
    });

    it.each([
      'City__c',
      'BillingCity',
      'Town__c',
      'Province__c',
      'MailingState',
      'OtherCountry',
      'Country__c',
      'County__c',
      'County',
      'District__c',
      'ShippingStreet',
      'Position__c',
      'Job_Title__c',
      'Department__c',
      'Division',
      'Team__c',
      'Make__c',
      'Model__c',
      'Language__c',
      'Timezone__c',
      'Color__c',
      'Comment__c',
      'Topic__c',
      'Middle_Name__c',
      'MiddleName',
      'Prefix__c',
      'Salutation',
      'Suffix',
      'Description',
      'Subject',
      'Industry',
      'Whatever__c'
    ])('%s makes something', name => {
      expect(text(name, {}, obj('Account')).length).toBeGreaterThan(0);
    });

    it('MiddleName, Salutation and Suffix use person values, not random codes', () => {
      for (const n of ['MiddleName', 'Salutation', 'Suffix']) {
        expect(text(n, {}, obj('Contact'))).not.toMatch(/^[A-Z0-9]{8}$/);
      }
    });

    it('County and Division are not codes', () => {
      expect(text('County', {}, obj('Account'))).not.toMatch(/^[A-Z0-9]{8}$/);
      expect(text('Division', {}, obj('Account'))).not.toMatch(/^[A-Z0-9]{8}$/);
    });

    it.each([
      ['Capacity__c', /^[A-Z0-9]{8}$/],
      ['Estate__c', /^[A-Z0-9]{8}$/],
      ['Paid__c', /^[A-Z0-9]{8}$/],
      ['Barcode__c', /^[A-Z0-9]{8}$/],
      ['Showcase__c', /^[A-Z0-9]{8}$/],
      ['History__c', /^[A-Z0-9]{8}$/],
      ['Corporate__c', /^[A-Z0-9]{8}$/],
      ['Embedded__c', /^[A-Z0-9]{8}$/],
      ['Leader__c', /^[A-Z0-9]{8}$/]
    ])('whole words only: %s is not a hint hit', (name, notPattern) => {
      expect(text(name)).not.toMatch(notPattern);
    });

    it('Capacity and Estate do not take city or state values', () => {
      const f = createFaker(99);
      const p = createPersona(f);
      const phrase = (n: string) => String(fakeValue(f, field({ name: n, kind: 'string' }), obj('X__c'), p));
      // The phrase fallback is "adjective verb noun", with spaces; a city or state is short.
      expect(phrase('Capacity__c')).toContain(' ');
      expect(phrase('Estate__c')).toContain(' ');
    });

    it('Image-named text fields get a URL', () => {
      expect(text('Logo__c')).toMatch(/^https:\/\/www\.example\.com\//);
    });

    it('ignores a namespace prefix', () => {
      expect(text('FinServ__City__c', {}, obj('X__c')).length).toBeGreaterThan(0);
      expect(text('npe01__Employer__c')).toBe(persona.company);
    });

    it('splits camelCase words', () => {
      expect(text('billingCityName__c').length).toBeGreaterThan(0);
      expect(text('GivenName__c')).toBe(persona.firstName);
    });

    it('short or unique text gets a code, long text gets paragraphs, metadata wins', () => {
      expect(text('Any__c', { length: 3 })).toMatch(/^[A-Z0-9]{8}$/);
      expect(text('Any__c', { unique: true })).toMatch(/^[A-Z0-9]{8}$/);
      expect(text('Kennzeichen__c', { unique: true })).toMatch(/^[A-Z0-9]{8}$/);
      expect(text('City__c', { length: 3 })).toMatch(/^[A-Z0-9]{8}$/);
      expect(text('Any__c', {}).length).toBeGreaterThan(0);
      expect(String(fakeValue(faker, field({ name: 'Body__c', kind: 'textarea' }), obj('X__c'), persona))).toMatch(
        /\.$/
      );
      expect(text('Notes__c', { kind: 'textarea' })).toMatch(/\.$/);
    });

    it('standard Title is a job title on Contact, Lead and User, a phrase elsewhere', () => {
      const f = createFaker(5);
      const p = createPersona(f);
      const jobTitles = new Set(Array.from({ length: 200 }, () => f.person.jobTitle()));
      for (const object of ['Contact', 'Lead', 'User']) {
        const t = String(fakeValue(createFaker(5), field({ name: 'Title', kind: 'string' }), obj(object), p));
        expect(t.length).toBeGreaterThan(0);
        expect(t.split(' ').length).toBeLessThanOrEqual(5);
      }
      const idea = String(fakeValue(createFaker(5), field({ name: 'Title', kind: 'string' }), obj('Idea'), p));
      expect(jobTitles.has(idea)).toBe(false);
      // A phrase from buzzPhrase is several words.
      expect(idea.split(' ').length).toBeGreaterThanOrEqual(2);
    });

    it('standard Company', () => {
      expect(text('Company', {}, obj('Lead'))).toBe(persona.company);
      expect(text('Name', {}, obj('Contact')).length).toBeGreaterThan(0);
    });
  });

  describe('other kinds', () => {
    it('phone, url, image url', () => {
      expect(String(fakeValue(faker, field({ name: 'P__c', kind: 'phone' }), obj('X__c')))).toMatch(
        /^\(\d{3}\) 555-01\d{2}$/
      );
      expect(String(fakeValue(faker, field({ name: 'U__c', kind: 'url' }), obj('X__c')))).toMatch(
        /^https:\/\/www\.example\.com\/[a-z0-9]{8}$/
      );
      expect(String(fakeValue(faker, field({ name: 'Photo__c', kind: 'url' }), obj('X__c')))).toMatch(/\.png$/);
    });

    it('multipicklist joins 1-3 values with semicolons; without values it is empty', () => {
      const values = ['A', 'B', 'C', 'D'];
      for (let i = 0; i < 10; i++) {
        const v = String(
          fakeValue(faker, field({ name: 'M__c', kind: 'multipicklist', picklistValues: values }), obj('X__c'))
        );
        const parts = v.split(';');
        expect(parts.length).toBeGreaterThanOrEqual(1);
        expect(parts.length).toBeLessThanOrEqual(3);
        for (const p of parts) expect(values).toContain(p);
      }
      expect(fakeValue(faker, field({ name: 'M__c', kind: 'multipicklist' }), obj('X__c'))).toBeUndefined();
    });

    it('boolean, date, datetime and time', () => {
      expect(typeof fakeValue(faker, field({ name: 'B__c', kind: 'boolean' }), obj('X__c'))).toBe('boolean');
      expect(String(fakeValue(faker, field({ name: 'D__c', kind: 'date' }), obj('X__c')))).toMatch(/^\d{4}-\d\d-\d\dT/);
      expect(String(fakeValue(faker, field({ name: 'T__c', kind: 'datetime' }), obj('X__c')))).toMatch(/^\d{4}-/);
      expect(String(fakeValue(faker, field({ name: 'At__c', kind: 'time' }), obj('X__c')))).toMatch(/^\d\d:\d\d:\d\d$/);
    });

    describe('dates by name', () => {
      const dateFaker = createFaker(17);
      const ref = dateFaker.defaultRefDate().getTime();
      const dateOf = (name: string, object = 'X__c'): number =>
        new Date(String(fakeValue(dateFaker, field({ name, kind: 'date' }), obj(object)))).getTime();
      const ageYears = (t: number): number => (ref - t) / (365.25 * 24 * 3600 * 1000);

      it.each(['Birthdate', 'Date_of_Birth__c', 'Dob__c', 'Birthday__c'])(
        '%s is an adult birth date in the past',
        name => {
          for (let i = 0; i < 20; i++) {
            const years = ageYears(dateOf(name));
            expect(years).toBeGreaterThanOrEqual(17.9);
            expect(years).toBeLessThanOrEqual(81);
          }
        }
      );

      it.each(['Expiry_Date__c', 'CloseDate', 'EndDate', 'ActivityDate', 'Renewal_Date__c', 'Due__c', 'End__c'])(
        '%s is after the reference date',
        name => {
          for (let i = 0; i < 20; i++) expect(dateOf(name)).toBeGreaterThanOrEqual(ref);
        }
      );

      it.each(['Hire_Date__c', 'CreatedDate', 'StartDate', 'Joined__c', 'Signed_Date__c'])(
        '%s is before the reference date',
        name => {
          for (let i = 0; i < 20; i++) expect(dateOf(name)).toBeLessThanOrEqual(ref);
        }
      );

      it('other dates span the past and the future', () => {
        const times = Array.from({ length: 60 }, () => dateOf('Other__c'));
        expect(Math.min(...times)).toBeLessThan(ref);
        expect(Math.max(...times)).toBeGreaterThan(ref);
      });
    });

    it('email follows the persona', () => {
      const email = String(fakeValue(faker, field({ name: 'E__c', kind: 'email' }), obj('X__c'), persona));
      expect(email).toBe(email.toLowerCase());
      expect(email.endsWith(`@${SEED_EMAIL_DOMAIN}`)).toBe(true);
    });
  });

  describe('number ranges', () => {
    it('longitude, percent, currency, unique', () => {
      for (let i = 0; i < 20; i++) {
        expect(Math.abs(num('Spot__Longitude__s', { scale: 6 }))).toBeLessThanOrEqual(180);
        expect(num('Share__c', { kind: 'percent' })).toBeLessThanOrEqual(100);
        expect(num('Cost__c', { kind: 'currency' })).toBeGreaterThanOrEqual(100);
        expect(num('Id__c', { kind: 'int', unique: true, precision: 3 })).toBeLessThanOrEqual(999);
      }
    });

    it.each([
      ['Rate__c', 0, 100],
      ['Interest_Rate__c', 0, 100],
      ['Probability', 0, 100],
      ['Build_Year__c', 1966, 2031],
      ['Age', 18, 90],
      ['Age__c', 18, 90],
      ['Rating__c', 1, 5],
      ['Review_Score__c', 1, 5],
      ['NumberOfEmployees', 1, 50_000],
      ['Number_Of_Employees__c', 1, 50_000],
      ['Seat_Count__c', 1, 500],
      ['Unit_Price__c', 5, 5_000],
      ['Amount', 10_000, 1_000_000],
      ['AnnualRevenue', 10_000, 1_000_000],
      ['Amount__c', 10_000, 1_000_000],
      ['Annual_Budget__c', 10_000, 1_000_000],
      ['Floor_Size__c', 1, 1_000],
      ['Capacity__c', 1, 1_000],
      ['Bedrooms__c', 1, 10_000],
      ['SqFootage__c', 1, 10_000],
      ['History__c', 1, 10_000],
      ['Corporate__c', 1, 10_000],
      ['Plain__c', 1, 10_000]
    ])('%s stays within %i..%i', (name, min, max) => {
      const seen: number[] = [];
      for (let i = 0; i < 30; i++) {
        const v = num(name);
        seen.push(v);
        expect(v).toBeGreaterThanOrEqual(min);
        expect(v).toBeLessThanOrEqual(max);
      }
      if (min === 1 && max === 10_000) expect(Math.max(...seen)).toBeGreaterThan(6);
    });

    it('latitude and longitude parts, standard or custom, get coordinates', () => {
      for (let i = 0; i < 40; i++) {
        expect(Math.abs(num('BillingLatitude', { scale: 6 }))).toBeLessThanOrEqual(90);
        expect(Math.abs(num('MailingLongitude', { scale: 6 }))).toBeLessThanOrEqual(180);
      }
      const big = Array.from({ length: 60 }, () => Math.abs(num('MailingLongitude', { scale: 6 })));
      expect(Math.max(...big)).toBeGreaterThan(90);
    });

    it('the size of a number is clamped by its digits', () => {
      for (let i = 0; i < 20; i++) expect(num('Annual_Budget__c', { precision: 3 })).toBeLessThanOrEqual(999);
      for (let i = 0; i < 20; i++) expect(num('Age__c', { precision: 1 })).toBeLessThanOrEqual(9);
    });

    it('handles a field with no integer digits', () => {
      const v = num('Frac__c', { precision: 2, scale: 2 });
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    });

    it('int fields produce whole numbers', () => {
      expect(Number.isInteger(num('Count__c', { kind: 'int' }))).toBe(true);
    });
  });
});

describe('generateSeedRecords retries and logging', () => {
  it('logs how many records an object got when some are dropped', () => {
    const logger = createStubLogger();
    const tiny = obj('Tiny__c', [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'Code__c', kind: 'picklist', required: true, unique: true, picklistValues: ['X'] })
    ]);
    const records = generateSeedRecords([tiny], new Map([['Tiny__c', 4]]), logger, { seed: 9 }).get('Tiny__c')!;
    expect(records).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith('Tiny__c: generated 1 of 4 requested record(s)');
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('locale en_US'));
  });

  it('retries a record that fails sanitizing before giving up on it', () => {
    const o = obj('R__c', [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'Code__c', kind: 'picklist', required: true, unique: true, picklistValues: ['X', 'Y', 'Z'] })
    ]);
    const records = generateSeedRecords([o], new Map([['R__c', 3]]), createStubLogger(), { seed: 21 }).get('R__c')!;
    expect(new Set(records.map(r => r.Code__c)).size).toBe(records.length);
    expect(records.length).toBeGreaterThan(0);
  });

  it('createFaker without a seed still returns a working faker', () => {
    expect(createFaker().person.firstName().length).toBeGreaterThan(0);
  });
});

describe('third-party safety', () => {
  const objects = ['Account', 'Contact', 'Lead', 'Vendor__c'].map(n =>
    obj(n, [
      field({ name: 'Email__c', kind: 'email', length: 80 }),
      field({ name: 'Phone__c', kind: 'phone', length: 40 }),
      field({ name: 'Website__c', kind: 'url' }),
      field({ name: 'Logo__c', kind: 'url' }),
      field({ name: 'Domain__c', kind: 'string' }),
      field({ name: 'Hostname__c', kind: 'string' })
    ])
  );

  it('uses only allowlisted emails, urls, domains and phones', () => {
    // Optionals may be blank (~10%), so each check is per present value; the seen counts
    // assert that every kind of value was actually generated somewhere in the fixed-seed sample.
    const seen = { email: 0, phone: 0, url: 0, domain: 0 };
    for (const seed of [1, 2, 3, 42, 1234]) {
      const out = generateSeedRecords(objects, new Map(objects.map(o => [o.name, 25])), createStubLogger(), { seed });
      for (const records of out.values()) {
        for (const r of records) {
          if (r.Email__c !== undefined) {
            seen.email++;
            expect(String(r.Email__c)).toMatch(/^[a-z0-9.]+@example\.com$/);
          }
          if (r.Phone__c !== undefined) {
            seen.phone++;
            expect(String(r.Phone__c)).toMatch(/^\(\d{3}\) 555-01\d{2}$/);
          }
          for (const k of ['Website__c', 'Logo__c']) {
            if (r[k] === undefined) continue;
            seen.url++;
            expect(new URL(String(r[k])).host).toBe(SEED_URL_HOST);
          }
          for (const k of ['Domain__c', 'Hostname__c']) {
            if (r[k] === undefined) continue;
            seen.domain++;
            expect(String(r[k])).toMatch(/^[a-z]+\.example\.com$/);
          }
        }
      }
    }
    expect(seen.email).toBeGreaterThan(0);
    expect(seen.phone).toBeGreaterThan(0);
    expect(seen.url).toBeGreaterThan(0);
    expect(seen.domain).toBeGreaterThan(0);
  });

  it('phone area codes never start with 0 or 1', () => {
    const faker = createFaker(5);
    for (let i = 0; i < 200; i++) {
      const v = String(fakeValue(faker, field({ name: 'P__c', kind: 'phone' }), obj('X__c')));
      expect(v).toMatch(/^\([2-9]\d{2}\)/);
    }
  });
});

describe('fakeRecord coordinate pairs', () => {
  it('blanks a latitude/longitude pair together or not at all', () => {
    const faker = createFaker(5);
    const geo = obj('Site__c', [
      field({ name: 'Loc__Latitude__s', kind: 'double', precision: 18, scale: 6 }),
      field({ name: 'Loc__Longitude__s', kind: 'double', precision: 18, scale: 6 })
    ]);
    let blank = 0;
    for (let i = 0; i < 600; i++) {
      const r = fakeRecord(faker, geo);
      const lat = r.Loc__Latitude__s !== undefined;
      expect(lat).toBe(r.Loc__Longitude__s !== undefined);
      if (!lat) blank++;
    }
    // About 10% blank: the pair is still optional.
    expect(blank).toBeGreaterThan(20);
    expect(blank).toBeLessThan(120);
  });
});

describe('regeneratePicklists', () => {
  const { regeneratePicklists, createFaker } = jest.requireActual(
    '../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator'
  );
  const object = {
    name: 'Case',
    label: 'Case',
    references: [],
    fields: [
      { name: 'Name', label: 'Name', kind: 'string', required: false },
      { name: 'Status', label: 'Status', kind: 'picklist', picklistValues: ['A', 'B', 'C', 'D'] }
    ]
  };

  it('returns only new picklist values from the allowed list', () => {
    const faker = createFaker(7);
    const next = regeneratePicklists(faker, object, { Name: 'x', Status: 'A' }, ['Status']);
    expect(Object.keys(next)).toEqual(['Status']);
    expect(['A', 'B', 'C', 'D']).toContain(next.Status);
  });

  it('regenerates a named non-picklist field (duplicate value) and ignores unnamed fields', () => {
    const faker = createFaker(7);
    const next = regeneratePicklists(faker, object, { Name: 'x', Status: 'A' }, ['Name']);
    expect(Object.keys(next)).toEqual(['Name']);
    expect(next.Name).not.toBe('x');
  });

  it('never returns inherited Object members for prototype-named picklists', () => {
    const faker = createFaker(7);
    const proto = {
      ...object,
      fields: [{ name: 'toString', label: 'T', kind: 'picklist', picklistValues: ['A', 'B'] }]
    };
    const next = regeneratePicklists(faker, proto, { toString: 'A' }, ['toString']);
    for (const v of Object.values(next)) expect(typeof v).not.toBe('function');
  });
});

describe('regeneratePicklists dedupe against the run', () => {
  const { regeneratePicklists, createFaker } = jest.requireActual(
    '../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator'
  );
  const uniquePick = (values: string[]) => ({
    name: 'Case',
    label: 'Case',
    references: [],
    fields: [{ name: 'Status', label: 'Status', kind: 'picklist', unique: true, picklistValues: values }]
  });

  it('never returns a value another accepted row already holds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const seen = new Set(['Status=a', 'Status=b', 'Status=c', 'Status=d']);
      const next = regeneratePicklists(
        createFaker(seed),
        uniquePick(['A', 'B', 'C', 'D']),
        { Status: 'A' },
        ['Status'],
        seen
      );
      // Own key 'a' is the only free one.
      expect(next.Status ?? 'A').toBe('A');
      expect(seen.has('Status=a')).toBe(true);
      expect(seen.size).toBe(4);
    }
  });

  it('still accepts a row whose key did not change', () => {
    const seen = new Set(['Status=a']);
    const next = regeneratePicklists(createFaker(3), uniquePick(['A']), { Status: 'A' }, ['Status'], seen);
    expect(next).toEqual({ Status: 'A' });
  });
});

describe('record type picklists', () => {
  const { regeneratePicklists, createFaker } = jest.requireActual(
    '../../../../../src/runtime/orchestrator/steps/seedData/seedGenerator'
  );
  const object: SeedObject = {
    name: 'case',
    label: 'Case',
    references: [],
    recordTypeIds: ['rtA', 'rtB'],
    recordTypePicklists: { rtA: { Status: ['A1', 'A2'] }, rtB: { Status: ['B1'] } },
    fields: [
      field({ name: 'Subject', kind: 'string', length: 40 }),
      field({ name: 'Status', kind: 'picklist', required: true, picklistValues: ['A1', 'A2', 'B1', 'X'] })
    ]
  };
  const gen = (o: SeedObject, count = 6, onShortfall?: jest.Mock) =>
    generateSeedRecords([o], new Map([[o.name, count]]), createStubLogger(), { seed: 3, onShortfall }).get(o.name)!;

  it('gives row k the record type ids[k % n] and only its picklist values', () => {
    gen(object).forEach((row, k) => {
      const rt = object.recordTypeIds![k % 2];
      expect(row.RecordTypeId).toBe(rt);
      expect(object.recordTypePicklists![rt].Status).toContain(row.Status);
    });
  });

  it('keeps row and record type aligned after a shortfall', () => {
    // 'Subject' is unique and 1 char long: only a few distinct values, so rows get dropped.
    const tight: SeedObject = {
      ...object,
      fields: [field({ name: 'Subject', kind: 'string', length: 1, unique: true }), object.fields[1]]
    };
    const onShortfall = jest.fn();
    const rows = gen(tight, 60, onShortfall);
    expect(onShortfall).toHaveBeenCalled();
    rows.forEach((row, k) => {
      const rt = tight.recordTypeIds![k % 2];
      expect(row.RecordTypeId).toBe(rt);
      expect(tight.recordTypePicklists![rt].Status).toContain(row.Status);
    });
  });

  it('leaves objects without narrowed values alone', () => {
    const plain: SeedObject = { ...object, recordTypePicklists: undefined };
    gen(plain).forEach(row => expect(plain.fields[1].picklistValues).toContain(row.Status));
  });

  it('regeneratePicklists draws only from the row record type', () => {
    for (let s = 1; s <= 10; s++) {
      const next = regeneratePicklists(createFaker(s), object, { Subject: 'x', Status: 'A1', RecordTypeId: 'rtA' }, [
        'Status'
      ]);
      if (next.Status !== undefined) expect(['A1', 'A2']).toContain(next.Status);
    }
  });

  it('keeps a dependent picklist valid inside the view', () => {
    const dep: SeedObject = {
      ...object,
      recordTypeIds: ['rtA'],
      recordTypePicklists: { rtA: { Tier: ['Gold'] } },
      fields: [
        field({ name: 'Region', kind: 'picklist', required: true, picklistValues: ['East', 'West'] }),
        field({
          name: 'Tier',
          kind: 'picklist',
          required: true,
          picklistValues: ['Gold', 'Basic'],
          controller: 'Region',
          validFor: { Gold: ['East'], Basic: ['West'] }
        })
      ]
    };
    gen(dep).forEach(row => {
      expect(row.Tier).toBe('Gold');
      expect(row.Region).toBe('East');
    });
  });
});
