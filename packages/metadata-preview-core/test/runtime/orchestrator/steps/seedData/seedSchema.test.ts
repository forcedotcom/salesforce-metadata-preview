import { Connection } from '@salesforce/core';
import {
  DescribeSObjectLike,
  buildSeedObjects,
  localSeedObject,
  toSeedObject
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedSchema';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

describe('toSeedObject', () => {
  const describe_: DescribeSObjectLike = {
    name: 'Child__c',
    label: 'Child',
    createable: true,
    fields: [
      { name: 'Id', label: 'Id', type: 'id', createable: false, nillable: false, defaultedOnCreate: true },
      {
        name: 'Name',
        label: 'Name',
        type: 'string',
        createable: true,
        nillable: false,
        defaultedOnCreate: false,
        length: 80
      },
      {
        name: 'OwnerId',
        label: 'Owner',
        type: 'reference',
        createable: true,
        nillable: false,
        defaultedOnCreate: true,
        referenceTo: ['User']
      },
      {
        name: 'Parent__c',
        label: 'Parent',
        type: 'reference',
        createable: true,
        nillable: false,
        defaultedOnCreate: false,
        referenceTo: ['Parent__c']
      },
      {
        name: 'Other__c',
        label: 'Other',
        type: 'reference',
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
        referenceTo: ['NotSeeded__c']
      },
      {
        name: 'Total__c',
        label: 'Total',
        type: 'currency',
        createable: false,
        nillable: true,
        defaultedOnCreate: false,
        calculated: true
      },
      {
        name: 'Stage__c',
        label: 'Stage',
        type: 'picklist',
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
        picklistValues: [
          { value: 'Open', active: true },
          { value: 'Old', active: false }
        ]
      },
      {
        name: 'Active__c',
        label: 'Active',
        type: 'boolean',
        createable: true,
        nillable: false,
        defaultedOnCreate: true
      }
    ]
  };

  it('keeps settable fields, drops system/calculated, and keeps only in-set references', () => {
    const o = toSeedObject(describe_, new Set(['Child__c', 'Parent__c']));
    expect(o.fields.map(f => f.name)).toEqual(['Name', 'Stage__c', 'Active__c']);
    expect(o.fields[0]).toMatchObject({ required: true, length: 80 });
    expect(o.fields[1].picklistValues).toEqual(['Open']);
    expect(o.fields[2].required).toBe(false); // defaulted on create
    expect(o.references).toEqual([{ field: 'Parent__c', target: 'Parent__c', required: true }]);
  });

  it('with fieldsInUse, keeps only used, required, and identity fields', () => {
    const o = toSeedObject(describe_, new Set(['Child__c', 'Parent__c']), new Set(['active__c']));
    expect(o.fields.map(f => f.name)).toEqual(['Name', 'Active__c']);
    expect(o.references.map(r => r.field)).toEqual(['Parent__c']); // required, so kept
  });
});

describe('buildSeedObjects', () => {
  const ref = (name: string, target: string, required = false) => ({
    name,
    label: name,
    type: 'reference',
    createable: true,
    nillable: !required,
    defaultedOnCreate: false,
    referenceTo: [target]
  });
  const text = (name: string) => ({
    name,
    label: name,
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false
  });
  const describes: Record<string, DescribeSObjectLike> = {
    Car__c: {
      name: 'Car__c',
      label: 'Car',
      createable: true,
      fields: [
        text('Name'),
        text('Notes__c'),
        ref('Buyer__c', 'Contact'),
        ref('Rep__c', 'User'),
        ref('Lot__c', 'Lot__c', true)
      ]
    },
    Lot__c: { name: 'Lot__c', label: 'Lot', createable: true, fields: [text('Name')] },
    Contact: {
      name: 'Contact',
      label: 'Contact',
      createable: true,
      fields: [{ ...text('LastName'), nillable: false }, text('Email'), text('Fax'), text('Title')]
    }
  };

  const usage = (
    customObjects: string[],
    standardObjects: string[] = [],
    definedObjects: string[] = [],
    fields: Record<string, string[]> = {}
  ) => ({
    customObjects,
    standardObjects,
    definedObjects,
    fieldsInUse: new Map(Object.entries(fields).map(([k, v]) => [k, new Set(v)]))
  });

  it('describes referenced objects and required parents, skips setup objects, trims objects the project does not define', async () => {
    const describe = jest.fn(async (name: string) => describes[name]);
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['Car__c'], ['Contact'], ['Car__c'], { Contact: ['email'] }),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['Car__c', 'Contact', 'Lot__c']);
    const byName = new Map(objects.map(o => [o.name, o]));
    // Defined in the project: all fields. Lookup to Contact is seeded because Contact is referenced.
    expect(byName.get('Car__c')!.fields.map(f => f.name)).toEqual(['Name', 'Notes__c']);
    expect(byName.get('Car__c')!.references.map(r => r.target)).toEqual(['Contact', 'Lot__c']);
    // Not defined in the project: only used + required + identity fields.
    expect(byName.get('Contact')!.fields.map(f => f.name)).toEqual(['LastName', 'Email', 'Title']);
    // Lot__c is a required parent, not defined in the project: identity field Name only.
    expect(byName.get('Lot__c')!.fields.map(f => f.name)).toEqual(['Name']);
  });

  it('does not describe an optional standard lookup target the project never references', async () => {
    const describe = jest.fn(async (name: string) => describes[name]);
    await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['Car__c'], [], ['Car__c']),
      200,
      createStubLogger()
    );
    expect(describe.mock.calls.map(c => c[0]).sort()).toEqual(['Car__c', 'Lot__c']);
  });

  it('never enumerates org objects', async () => {
    const describe = jest.fn(async (name: string) => describes[name]);
    const describeGlobal = jest.fn();
    await buildSeedObjects(
      { describe, describeGlobal } as unknown as Connection,
      usage(['Car__c']),
      200,
      createStubLogger()
    );
    expect(describeGlobal).not.toHaveBeenCalled();
  });

  it('honors the object cap', async () => {
    const capped = await buildSeedObjects(
      { describe: jest.fn(async (name: string) => describes[name]) } as unknown as Connection,
      usage(['Car__c'], ['Contact']),
      2,
      createStubLogger()
    );
    expect(capped.map(o => o.name)).toEqual(['Car__c', 'Contact']);
  });

  it('falls back to a source-built schema for a custom object describe cannot find, and skips a standard one', async () => {
    const logger = createStubLogger();
    const describe = jest.fn(async (name: string) => {
      if (name === 'Ghost__c' || name === 'Contact') throw new Error('NOT_FOUND');
      return describes[name];
    });
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['Ghost__c'], ['Contact'], [], { Ghost__c: ['color__c', 'name', 'standardthing'] }),
      200,
      logger
    );
    expect(objects.map(o => o.name)).toEqual(['Ghost__c']);
    expect(objects[0].fields.map(f => f.name)).toEqual(['Name', 'color__c']);
    expect(logger.warn).toHaveBeenCalledWith('Skipping Contact: describe failed: NOT_FOUND');
  });

  it('wires a lookup to a source-built object', async () => {
    const describe = jest.fn(async (name: string) => {
      if (name === 'Lot__c') throw new Error('NOT_FOUND');
      return describes[name];
    });
    const objects = await buildSeedObjects(
      { describe } as unknown as Connection,
      usage(['Car__c']),
      200,
      createStubLogger()
    );
    const car = objects.find(o => o.name === 'Car__c')!;
    expect(car.references.map(r => r.target)).toContain('Lot__c');
    expect(objects.map(o => o.name)).toContain('Lot__c');
  });

  it('logs a failed standard describe as text, not an error object', async () => {
    const logger = createStubLogger();
    const describe = jest.fn(async () => {
      throw new Error('no access');
    });
    await buildSeedObjects({ describe } as unknown as Connection, usage([], ['Contact']), 200, logger);
    expect(logger.warn).toHaveBeenCalledWith('Skipping Contact: describe failed: no access');
  });
});

describe('localSeedObject', () => {
  it('has a required Name and only custom fields from source', () => {
    const o = localSeedObject('Ghost__c', new Set(['color__c', 'name', 'rating']));
    expect(o.fields.map(f => f.name)).toEqual(['Name', 'color__c']);
    expect(o.fields[0].required).toBe(true);
    expect(o.references).toEqual([]);
  });
});

describe('toSeedObject special references', () => {
  it('keeps User lookups (not OwnerId) and assignable record types apart from seeded references', () => {
    const ref = (name: string, referenceTo: string[]) => ({
      name,
      label: name,
      type: 'reference',
      createable: true,
      nillable: true,
      defaultedOnCreate: false,
      referenceTo
    });
    const o = toSeedObject(
      {
        name: 'Car__c',
        label: 'Car',
        createable: true,
        fields: [ref('OwnerId', ['Group', 'User']), ref('Manager__c', ['User'])],
        recordTypeInfos: [
          { recordTypeId: '012MASTER', available: true, master: true },
          { recordTypeId: '012A', available: true, master: false },
          { recordTypeId: '012HIDDEN', available: false, master: false }
        ]
      },
      new Set(['Car__c'])
    );
    expect(o.references).toEqual([]);
    expect(o.userReferences).toEqual(['Manager__c']);
    expect(o.recordTypeIds).toEqual(['012A']);
  });
});

describe('fields the seeder cannot or may not write', () => {
  const f = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
    name,
    label: name,
    type,
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...extra
  });
  // validFor bitmaps over [US, CA]: bit 0 = 0x80 ("gA=="), bit 1 = 0x40 ("QA==").
  const describe_: DescribeSObjectLike = {
    name: 'Account',
    label: 'Account',
    createable: true,
    fields: [
      f('Name', 'string'),
      f('Secret__c', 'encryptedstring', { custom: true, length: 20 }),
      f('Notes__c', 'textarea', { custom: true, extraTypeInfo: 'richtextarea' }),
      f('Total__c', 'currency', { custom: true, calculated: true, createable: false }),
      f('Hidden__c', 'string', { custom: true, createable: false }),
      f('Spot__c', 'location', { custom: true, createable: false }),
      f('Spot__Latitude__s', 'double', { custom: true, precision: 18, scale: 15 }),
      f('Blob__c', 'base64', { custom: true }),
      f('BillingCountry', 'string'),
      f('BillingState', 'string'),
      f('BillingCountryCode', 'picklist', {
        picklistValues: [
          { value: 'US', active: true },
          { value: 'CA', active: true }
        ]
      }),
      f('BillingStateCode', 'picklist', {
        dependentPicklist: true,
        controllerName: 'BillingCountryCode',
        picklistValues: [
          { value: 'NY', active: true, validFor: 'gA==' },
          { value: 'ON', active: true, validFor: 'QA==' }
        ]
      }),
      f('Active__c', 'boolean', { custom: true }),
      f('Tier__c', 'picklist', {
        custom: true,
        dependentPicklist: true,
        controllerName: 'Active__c',
        picklistValues: [
          { value: 'Gold', active: true, validFor: 'QA==' },
          { value: 'None', active: true, validFor: 'gA==' }
        ]
      })
    ]
  };
  const account = toSeedObject(describe_, new Set(['Account']));
  const byName = new Map(account.fields.map(x => [x.name, x]));

  it('fills encrypted text and rich text; skips formula, compound parent, base64 and code-derived text', () => {
    expect([...byName.keys()]).toEqual([
      'Name',
      'Secret__c',
      'Notes__c',
      'Spot__Latitude__s',
      'BillingCountryCode',
      'BillingStateCode',
      'Active__c',
      'Tier__c'
    ]);
    expect(byName.get('Secret__c')).toMatchObject({ kind: 'string', length: 20 });
    expect(byName.get('Notes__c')!.richText).toBe(true);
  });

  it('decodes dependent picklist rules from validFor, for picklist and checkbox controllers', () => {
    expect(byName.get('BillingStateCode')).toMatchObject({
      controller: 'BillingCountryCode',
      validFor: { NY: ['US'], ON: ['CA'] }
    });
    expect(byName.get('Tier__c')!.validFor).toEqual({ Gold: ['true'], None: ['false'] });
  });
});
