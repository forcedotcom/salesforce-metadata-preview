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
    [field({ name: 'f', kind: 'picklist', picklistValues: ['Open'] }), 'open', 'Open'],
    [field({ name: 'f', kind: 'picklist', picklistValues: ['Open'] }), 'Closed', undefined],
    [field({ name: 'f', kind: 'multipicklist', picklistValues: ['A', 'B'] }), 'a; X ;B', 'A;B'],
    [field({ name: 'f', kind: 'boolean' }), 'yes', true],
    [field({ name: 'f', kind: 'boolean' }), 'Ja', true],
    [field({ name: 'f', kind: 'boolean' }), 'Nein', false],
    [field({ name: 'f', kind: 'boolean' }), 'はい', true],
    [field({ name: 'f', kind: 'boolean' }), 'いいえ', false],
    [field({ name: 'f', kind: 'boolean' }), 'oui', true],
    [field({ name: 'f', kind: 'boolean' }), 1, true],
    [field({ name: 'f', kind: 'boolean' }), 'maybe', undefined],
    [field({ name: 'f', kind: 'picklist', picklistValues: ['Rot', 'Größe'] }), 'GRÖSSE ', undefined],
    [field({ name: 'f', kind: 'picklist', picklistValues: ['赤', 'ＡＢ'] }), 'ab', 'ＡＢ'],
    [field({ name: 'f', kind: 'currency', precision: 8, scale: 2 }), '1.234,56 €', 1234.56],
    [field({ name: 'f', kind: 'currency', precision: 8, scale: 2 }), '¥1,234.5', 1234.5],
    [field({ name: 'f', kind: 'double', precision: 8, scale: 1 }), '3,5', 3.5],
    [field({ name: 'f', kind: 'int' }), '１２３', 123],
    [field({ name: 'f', kind: 'int' }), '4.6', 5],
    [field({ name: 'f', kind: 'currency', precision: 5, scale: 2 }), '$123.456', 123.46],
    [field({ name: 'f', kind: 'currency', precision: 5, scale: 2 }), 12345, undefined],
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
      { Name: 'B', Color__c: 'blue' }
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

  it('keeps unicode names, matches picklists case-insensitively and reads localized booleans', () => {
    expect(
      sanitizeRecords(fahrzeug, [
        { Name: 'Größenwahn ☃', Farbe__c: 'rot', Aktiv__c: 'ja' },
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
