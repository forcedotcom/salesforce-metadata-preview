import { coerceValue, sanitizeRecords } from '../../../../../src/runtime/orchestrator/steps/seedData/seedSanitizer';
import { SeedField, SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';

const obj = (name: string, refs: SeedObject['references'] = [], fields: SeedField[] = []): SeedObject => ({
  name,
  label: name,
  fields,
  references: refs
});

const field = (overrides: Partial<SeedField> & Pick<SeedField, 'name' | 'kind'>): SeedField => ({
  label: overrides.name,
  required: false,
  ...overrides
});

describe('coerceValue', () => {
  it.each([
    [field({ name: 'f', kind: 'string', length: 3 }), 'abcdef', 'abc'],
    [field({ name: 'f', kind: 'email' }), 'nope', undefined],
    [field({ name: 'f', kind: 'url' }), 'example.com', 'https://example.com'],
    [field({ name: 'f', kind: 'picklist', picklistValues: ['Open'] }), 'Closed', undefined],
    [field({ name: 'f', kind: 'multipicklist', picklistValues: ['A', 'B'] }), 'A; X ;B', 'A;B'],
    [field({ name: 'f', kind: 'picklist', picklistValues: ['Open'] }), 'open', undefined],
    [field({ name: 'f', kind: 'boolean' }), 'true', true],
    [field({ name: 'f', kind: 'boolean' }), 'false', false],
    [field({ name: 'f', kind: 'boolean' }), true, true],
    [field({ name: 'f', kind: 'boolean' }), 1, undefined],
    [field({ name: 'f', kind: 'boolean' }), 'maybe', undefined],
    [field({ name: 'f', kind: 'currency', precision: 8, scale: 2 }), '1234.567', 1234.57],
    [field({ name: 'f', kind: 'currency', precision: 8, scale: 2 }), '1.234,56 €', undefined],
    [field({ name: 'f', kind: 'int' }), '4.6', 5],
    [field({ name: 'f', kind: 'int', precision: 3 }), 999, 999],
    [field({ name: 'f', kind: 'int', precision: 3 }), -999, -999],
    [field({ name: 'f', kind: 'int', precision: 3 }), 1000, undefined],
    [field({ name: 'f', kind: 'int', precision: 9 }), 1234567890123456, undefined],
    [field({ name: 'f', kind: 'currency', precision: 5, scale: 2 }), 12345, undefined],
    [field({ name: 'f', kind: 'double', precision: 5, scale: 2 }), 999.99, 999.99],
    [field({ name: 'f', kind: 'double', precision: 5, scale: 2 }), 1000, undefined],
    [field({ name: 'f', kind: 'double', precision: 5, scale: 5 }), 0.12345, 0.12345],
    [field({ name: 'f', kind: 'double', precision: 5, scale: 5 }), 0, 0],
    [field({ name: 'f', kind: 'double', precision: 5, scale: 5 }), 1.5, undefined],
    [field({ name: 'f', kind: 'double', precision: 18, scale: 0 }), 100000000000001001, undefined],
    [field({ name: 'f', kind: 'date' }), '2026-03-04T10:00:00Z', '2026-03-04'],
    [field({ name: 'f', kind: 'time' }), '09:30', '09:30:00.000Z'],
    [field({ name: 'f', kind: 'time' }), '25:00', undefined]
  ])('%#: %p <- %p', (f, input, expected) => {
    const out = coerceValue(input, f);
    if (expected === undefined) expect(typeof out).toBe('symbol');
    else expect(out).toEqual(expected);
  });
});

describe('sanitizeRecords', () => {
  const car = obj(
    'Car__c',
    [],
    [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'Color__c', kind: 'picklist', required: true, picklistValues: ['Red', 'Blue'] })
    ]
  );

  it('drops unknown keys, fills safe required fallbacks, drops incomplete and duplicate rows', () => {
    const out = sanitizeRecords(car, [
      { name: 'A', Color__c: 'Green', Id: 'x', Owner__c: 'y' },
      { Name: 'a', Color__c: 'Blue' },
      { Color__c: 'Red' },
      { Name: 'B', Color__c: 'Blue' }
    ]);
    expect(out).toEqual([
      { Name: 'A', Color__c: 'Red' },
      { Name: 'B', Color__c: 'Blue' }
    ]);
  });
});

describe('sanitizeRecords with non-English data', () => {
  const fahrzeug = obj(
    'Fahrzeug__c',
    [],
    [
      field({ name: 'Name', kind: 'string', required: true, label: 'Bezeichnung' }),
      field({ name: 'Farbe__c', kind: 'picklist', required: true, picklistValues: ['Rot', 'Blau'], label: 'Farbe' }),
      field({ name: 'Aktiv__c', kind: 'boolean', label: 'Aktiv' })
    ]
  );

  it('keeps unicode names, matches picklists exactly and reads boolean strings', () => {
    expect(
      sanitizeRecords(fahrzeug, [
        { Name: 'Größenwahn ☃', Farbe__c: 'Rot', Aktiv__c: 'true' },
        { Name: 'x', Farbe__c: 'Gelb' }
      ])
    ).toEqual([
      { Name: 'Größenwahn ☃', Farbe__c: 'Rot', Aktiv__c: true },
      // Gelb is not allowed: the required picklist falls back to its first value.
      { Name: 'x', Farbe__c: 'Rot' }
    ]);
  });
});

describe('dependent picklists', () => {
  const account = obj(
    'Account',
    [],
    [
      field({ name: 'Name', kind: 'string', required: true }),
      field({ name: 'BillingCountryCode', kind: 'picklist', picklistValues: ['US', 'CA'] }),
      field({
        name: 'BillingStateCode',
        kind: 'picklist',
        picklistValues: ['NY', 'ON'],
        controller: 'BillingCountryCode',
        validFor: { NY: ['US'], ON: ['CA'] }
      }),
      field({ name: 'Active__c', kind: 'boolean' }),
      field({
        name: 'Tier__c',
        kind: 'picklist',
        picklistValues: ['Gold', 'None'],
        controller: 'Active__c',
        validFor: { Gold: ['true'], None: ['false'] }
      })
    ]
  );

  it('keeps a dependent value valid under its controller, else swaps or drops it', () => {
    const out = sanitizeRecords(account, [
      { Name: 'a', BillingCountryCode: 'US', BillingStateCode: 'ON', Active__c: true, Tier__c: 'None' },
      { Name: 'b', BillingCountryCode: 'CA', BillingStateCode: 'ON' },
      { Name: 'c', BillingStateCode: 'NY', Tier__c: 'Gold' }
    ]);
    expect(out).toEqual([
      { Name: 'a', BillingCountryCode: 'US', BillingStateCode: 'NY', Active__c: true, Tier__c: 'Gold' },
      { Name: 'b', BillingCountryCode: 'CA', BillingStateCode: 'ON' },
      { Name: 'c' }
    ]);
  });
});

describe('dependent picklist fallback', () => {
  const picks = field({
    name: 'Pick__c',
    kind: 'picklist',
    picklistValues: ['A', 'B', 'C', 'D'],
    controller: 'Ctl__c',
    validFor: { A: ['x'], B: ['x'], C: ['x'], D: ['y'] }
  });
  const object = obj('T__c', [], [field({ name: 'Ctl__c', kind: 'picklist', picklistValues: ['x', 'y'] }), picks]);
  const raw = () => Array.from({ length: 30 }, () => ({ Ctl__c: 'x', Pick__c: 'D' }));
  const seeded = (): (() => number) => {
    let n = 7;
    return () => ((n = (n * 16807) % 2147483647) - 1) / 2147483646;
  };

  it('varies picks across records, always valid, and repeats per run', () => {
    const first = sanitizeRecords(object, raw(), new Set(), seeded()).map(r => r.Pick__c);
    const second = sanitizeRecords(object, raw(), new Set(), seeded()).map(r => r.Pick__c);
    expect(first).toEqual(second);
    expect(new Set(first).size).toBeGreaterThan(1);
    expect(first.every(v => ['A', 'B', 'C'].includes(String(v)))).toBe(true);
  });

  it('varies with the default random source too, deterministically', () => {
    const a = sanitizeRecords(object, raw()).map(r => r.Pick__c);
    expect(new Set(a).size).toBeGreaterThan(1);
    expect(sanitizeRecords(object, raw()).map(r => r.Pick__c)).toEqual(a);
  });

  it.each([
    ['describe order', false],
    ['reversed order', true]
  ])('leaves a chain A -> B -> C fully valid (%s)', (_name, reversed) => {
    const a = field({ name: 'A__c', kind: 'picklist', picklistValues: ['a1', 'a2'] });
    const b = field({
      name: 'B__c',
      kind: 'picklist',
      picklistValues: ['b1', 'b2'],
      controller: 'A__c',
      validFor: { b1: ['a1'], b2: ['a2'] }
    });
    const c = field({
      name: 'C__c',
      kind: 'picklist',
      picklistValues: ['c1', 'c2'],
      controller: 'B__c',
      validFor: { c1: ['b1'], c2: ['b2'] }
    });
    const fields = reversed ? [c, b, a] : [a, b, c];
    const [out] = sanitizeRecords(obj('Chain__c', [], fields), [{ A__c: 'a1', B__c: 'b2', C__c: 'c2' }]);
    expect(out).toEqual({ A__c: 'a1', B__c: 'b1', C__c: 'c1' });
  });
});

describe('sanitizeRecords with reference-only objects', () => {
  const refs = [{ field: 'AccountId', target: 'Account', required: true }];

  it('keeps records of a master-detail-only (junction) object', () => {
    const junction = obj('Junction__c', [
      { field: 'A__c', target: 'A__c', required: true },
      { field: 'B__c', target: 'B__c', required: true }
    ]);
    expect(sanitizeRecords(junction, [{}, {}])).toEqual([{}, {}]);
  });

  it('keeps records of a lookup-only object', () => {
    const role = obj('OpportunityContactRole', [{ field: 'OpportunityId', target: 'Opportunity', required: false }]);
    expect(sanitizeRecords(role, [{ Bogus: 'x' }])).toEqual([{}]);
  });

  it('still drops empty records when there are no scalars and no references', () => {
    expect(sanitizeRecords(obj('Empty__c'), [{}, { Bogus: 'x' }])).toEqual([]);
  });

  it('does not collapse multiple reference-only records in dedupe', () => {
    const seen = new Set<string>();
    const object = obj('Link__c', refs);
    expect(sanitizeRecords(object, [{}, {}, {}], seen)).toHaveLength(3);
    expect(sanitizeRecords(object, [{}], seen)).toHaveLength(1);
  });
});

describe('prototype-named keys', () => {
  const picks = field({
    name: 'Pick__c',
    kind: 'picklist',
    picklistValues: ['constructor', '__proto__', 'toString', 'A'],
    controller: 'Ctl__c',
    validFor: { A: ['x'] }
  });
  const ctl = field({ name: 'Ctl__c', kind: 'picklist', picklistValues: ['x'] });

  it.each(['constructor', '__proto__', 'toString'])(
    'treats picklist value %s as having no validFor rule, without throwing',
    value => {
      const out = sanitizeRecords(obj('T__c', [], [ctl, picks]), [{ Ctl__c: 'x', Pick__c: value }]);
      expect(out).toHaveLength(1);
      expect(out[0].Pick__c).toBe('A');
    }
  );

  it.each(['toString', 'constructor', 'hasOwnProperty'])(
    'does not treat a required field named %s as already set',
    name => {
      const required = field({ name, kind: 'boolean', required: true });
      expect(sanitizeRecords(obj('T__c', [], [required]), [{}])).toEqual([{ [name]: false }]);
    }
  );
});
