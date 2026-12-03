import {
  SEED_SCHEMA_VERSION,
  canonicalSeedString,
  computeSeedFingerprint,
  stableStringify
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedFingerprint';
import { SeedObject } from '../../../../../src/runtime/orchestrator/steps/seedData/seedTypes';

const base = (): SeedObject => ({
  name: 'Car__c',
  label: 'Car',
  fields: [
    { name: 'Name', label: 'Name', kind: 'string', required: true, length: 80 },
    { name: 'Stage__c', label: 'Stage', kind: 'picklist', required: false, picklistValues: ['B', 'A'] }
  ],
  references: [{ field: 'Owner__c', target: 'Acct__c', required: true }],
  userReferences: ['U2__c', 'U1__c'],
  recordTypeIds: ['012B', '012A'],
  recordTypeNames: { '012B': 'Sport', '012A': 'Basic' },
  recordTypePicklists: { '012B': { Stage__c: ['B'] } }
});
const fp = (o: SeedObject, extra = {}) => computeSeedFingerprint(o, { locale: 'en_US', ...extra });

describe('seedFingerprint', () => {
  it('is a 16 char hex (64-bit) and stable', () => {
    expect(fp(base())).toMatch(/^[0-9a-f]{16}$/);
    expect(fp(base())).toBe(fp(base()));
  });

  it('starts the canonical string with the schema version', () => {
    expect(canonicalSeedString(base(), { locale: 'en_US' }).startsWith(`v${SEED_SCHEMA_VERSION}:`)).toBe(true);
  });

  it('ignores field order, labels and sort order of id lists', () => {
    const o = base();
    o.fields = [...o.fields].reverse().map(f => ({ ...f, label: `${f.label}!` }));
    o.userReferences = ['U1__c', 'U2__c'];
    o.recordTypeIds = ['012A', '012B'];
    expect(fp(o)).toBe(fp(base()));
  });

  it('keeps picklist value order significant', () => {
    const o = base();
    o.fields[1].picklistValues = ['A', 'B'];
    expect(fp(o)).not.toBe(fp(base()));
  });

  it.each([
    ['kind', (o: SeedObject) => (o.fields[0].kind = 'textarea')],
    ['required', (o: SeedObject) => (o.fields[0].required = false)],
    ['length', (o: SeedObject) => (o.fields[0].length = 40)],
    ['precision', (o: SeedObject) => (o.fields[0].precision = 5)],
    ['scale', (o: SeedObject) => (o.fields[0].scale = 2)],
    ['unique', (o: SeedObject) => (o.fields[0].unique = true)],
    ['richText', (o: SeedObject) => (o.fields[0].richText = true)],
    ['controller', (o: SeedObject) => (o.fields[1].controller = 'X__c')],
    ['validFor', (o: SeedObject) => (o.fields[1].validFor = { A: ['x'] })],
    ['references', (o: SeedObject) => (o.references[0].required = false)],
    ['userReferences', (o: SeedObject) => o.userReferences!.push('U3__c')],
    ['record types', (o: SeedObject) => o.recordTypeIds!.push('012C')],
    ['name', (o: SeedObject) => (o.name = 'Boat__c')],
    ['label', (o: SeedObject) => (o.label = 'Boat')],
    ['added field', (o: SeedObject) => o.fields.push({ name: 'N__c', label: 'N', kind: 'int', required: false })]
  ])('changes when %s changes', (_n, mutate) => {
    const o = base();
    mutate(o);
    expect(fp(o)).not.toBe(fp(base()));
  });

  describe('record types', () => {
    const elsewhere = (): SeedObject => {
      const o = base();
      o.recordTypeIds = ['012Z', '012Y'];
      o.recordTypeNames = { '012Z': 'Sport', '012Y': 'Basic' };
      o.recordTypePicklists = { '012Z': { Stage__c: ['B'] } };
      return o;
    };

    it('is the same for the same record types with different ids in another org', () => {
      expect(fp(elsewhere())).toBe(fp(base()));
    });

    it('changes when a record type picklist changes', () => {
      const o = elsewhere();
      o.recordTypePicklists = { '012Z': { Stage__c: ['A', 'B'] } };
      expect(fp(o)).not.toBe(fp(base()));
    });

    it('changes when a record type is removed or renamed', () => {
      const removed = elsewhere();
      removed.recordTypeIds = ['012Z'];
      expect(fp(removed)).not.toBe(fp(base()));
      const renamed = elsewhere();
      renamed.recordTypeNames = { '012Z': 'Sport', '012Y': 'Other' };
      expect(fp(renamed)).not.toBe(fp(base()));
    });
  });

  it('sorts validFor controller values', () => {
    const a = base();
    a.fields[1].validFor = { A: ['x', 'y'] };
    const b = base();
    b.fields[1].validFor = { A: ['y', 'x'] };
    expect(fp(a)).toBe(fp(b));
  });

  it('changes with locale', () => {
    expect(computeSeedFingerprint(base(), { locale: 'de_DE' })).not.toBe(fp(base()));
  });

  describe('validation rules', () => {
    const rule = { active: true, errorConditionFormula: 'A > 1', errorDisplayField: 'A' };
    it('changes when a rule is added, deactivated or edited', () => {
      const withRule = fp(base(), { validationRules: [rule] });
      expect(withRule).not.toBe(fp(base()));
      expect(fp(base(), { validationRules: [{ ...rule, active: false }] })).not.toBe(withRule);
      expect(fp(base(), { validationRules: [{ ...rule, errorConditionFormula: 'A > 2' }] })).not.toBe(withRule);
      expect(fp(base(), { validationRules: [{ ...rule, errorDisplayField: 'B' }] })).not.toBe(withRule);
    });
    it('ignores CRLF and whitespace differences and rule order', () => {
      const r2 = { active: true, errorConditionFormula: 'B', errorDisplayField: '' };
      const a = fp(base(), { validationRules: [rule, r2] });
      const b = fp(base(), {
        validationRules: [r2, { ...rule, errorConditionFormula: '  A\r\n  >   1 ' }]
      });
      expect(a).toBe(b);
    });
    it('keeps whitespace inside string literals', () => {
      const f = (formula: string): string =>
        fp(base(), { validationRules: [{ ...rule, errorConditionFormula: formula }] });
      expect(f("X = 'a  b'")).not.toBe(f("X = 'a b'"));
      expect(f('X = "a  b"')).not.toBe(f('X = "a b"'));
      // An escaped quote does not end the literal, so the spacing after it still counts.
      expect(f("X = 'it\\'s  x'")).not.toBe(f("X = 'it\\'s x'"));
      expect(f("X   =   'a b'")).toBe(f("X = 'a b'"));
    });
  });

  it('stableStringify sorts keys, drops undefined and keeps array order', () => {
    expect(stableStringify({ b: 1, a: [2, 1], c: undefined })).toBe('{"a":[2,1],"b":1}');
    expect(stableStringify(undefined)).toBe('null');
    expect(stableStringify([undefined])).toBe('[null]');
  });
});
