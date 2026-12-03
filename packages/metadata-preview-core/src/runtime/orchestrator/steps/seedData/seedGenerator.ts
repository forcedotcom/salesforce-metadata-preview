import { Faker, base, en } from '@faker-js/faker';
import { ILogger } from '../../../../sdk/logger';
import { dedupeKeys, hasOwn, sanitizeRecords } from './seedSanitizer';
import { SeedField, SeedObject, SeedRecord } from './seedTypes';

/** Reference "now" for seeded runs, so a seed gives the same dates whenever it runs. */
const SEEDED_REF_DATE = new Date('2026-01-01T00:00:00.000Z');
/** Share of optional fields left blank, like real data. */
const BLANK_RATIO = 0.1;
/** Decimals drawn for a number; enough for coordinates, and safe for wide-scale fields. */
const MAX_FRACTION_DIGITS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Integer digits a JS number holds exactly; more and distinct values collapse. */
const SAFE_INTEGER_DIGITS = 15;
/** Tries per record before giving up on one that keeps colliding on a unique field. */
const MAX_ATTEMPTS = 5;
/** Text fields this short or shorter get a short code, not a phrase. */
const SHORT_TEXT_LENGTH = 5;

// ---------------------------------------------------------------------------
// Locale
// ---------------------------------------------------------------------------

/**
 * Pick a faker locale for a Salesforce locale. Locale support is a planned goal, to be
 * picked up later: the input is ignored and every locale falls back to English, so only
 * the default locale is seeded. Only faker's `en` and `base` locales are bundled; widen
 * this when localization is added.
 */
export function resolveFakerLocale(_userLocale?: string): string {
  return 'en_US';
}

/**
 * A faker for the given Salesforce user locale. `seed` makes its output
 * repeatable (tests): it also pins the reference date, so date fields do not
 * drift with the clock. Unseeded fakers use the real current time.
 */
export function createFaker(seed?: number, userLocale?: string): Faker {
  resolveFakerLocale(userLocale);
  const faker = new Faker({ locale: [en, base] });
  if (seed !== undefined) {
    faker.seed(seed);
    faker.setDefaultRefDate(SEEDED_REF_DATE);
  }
  return faker;
}

// ---------------------------------------------------------------------------
// Values: one record's person and company, so its name, email and company
// fields agree.
// ---------------------------------------------------------------------------

export interface Persona {
  firstName: string;
  lastName: string;
  company: string;
}

export function createPersona(faker: Faker): Persona {
  return { firstName: faker.person.firstName(), lastName: faker.person.lastName(), company: faker.company.name() };
}

const fullName = (p: Persona): string => `${p.firstName} ${p.lastName}`;

// ---------------------------------------------------------------------------
// What a field wants. Metadata first (type, limits, picklist values, unique).
// Then standard API names, which are language-neutral. English name keywords
// are only a last, minor fallback for custom names, matched on whole words.
// ---------------------------------------------------------------------------

/**
 * One hint: what it matches and what it makes. Rows are tried in order; the
 * first match wins.
 */
interface HintRow<G> {
  id: string;
  /** Standard API names (lowercase, address prefix removed). Language-neutral, exact match. */
  standard?: readonly string[];
  /** English phrases of 1 or 2 words, matched against the trailing words of the name. Fallback only. */
  keywords: readonly string[];
  generate: G;
}

/** `Billing_City__c` -> `['billing', 'city']`; `npsp__Total_Amount__c` -> `['total', 'amount']`. */
const nameTokens = (apiName: string): string[] =>
  apiName
    .replace(/__[a-z]{1,3}$/i, '')
    .replace(/^[a-z0-9]+__/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .toLowerCase()
    .split(' ')
    .filter(Boolean);

/** `employees` -> `employee`. Applied to both sides of a comparison, so it only has to be consistent. */
const singular = (word: string): string =>
  word.length > 2 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;

/**
 * The first row whose standard name equals `standard`, else whose keyword
 * equals the last 1 or 2 words of `tokens` (head noun). Whole words only, so
 * `Capacity` never hits `city` and `Paid` never hits `id`.
 */
function matchRow<R extends HintRow<unknown>>(
  rows: readonly R[],
  tokens: readonly string[],
  standard?: string
): R | undefined {
  if (standard !== undefined) {
    const hit = rows.find(row => row.standard?.includes(standard));
    if (hit) return hit;
  }
  const words = tokens.map(singular);
  return rows.find(row =>
    row.keywords.some(keyword => {
      const parts = keyword.split(' ').map(singular);
      return parts.length <= words.length && parts.every((part, i) => words[words.length - parts.length + i] === part);
    })
  );
}

/** A standard (non-custom) field or object: no `__` in its API name. */
const isStandard = (apiName: string): boolean => !apiName.includes('__');

const ADDRESS_PREFIX_RE = /^(billing|shipping|mailing|other|person)/;

/** Lowercased standard API name without Billing/Shipping/Mailing/Other/Person; undefined for custom fields. */
const standardKey = (field: SeedField): string | undefined =>
  isStandard(field.name) ? field.name.toLowerCase().replace(ADDRESS_PREFIX_RE, '') : undefined;

// Shared word lists, so object names and `<concept> name` fields agree.
const COMPANY_WORDS = [
  'company',
  'account',
  'organization',
  'organisation',
  'org',
  'vendor',
  'supplier',
  'partner',
  'customer',
  'client',
  'dealer',
  'distributor',
  'manufacturer',
  'employer',
  'institution',
  'business'
];
const PERSON_WORDS = [
  'contact',
  'person',
  'people',
  'lead',
  'individual',
  'user',
  'employee',
  'staff',
  'member',
  'candidate',
  'applicant',
  'patient',
  'student',
  'donor',
  'attendee',
  'guest',
  'agent',
  'author'
];
const PRODUCT_WORDS = [
  'product',
  'item',
  'sku',
  'good',
  'merchandise',
  'equipment',
  'device',
  'part',
  'material',
  'asset',
  'service'
];
const withName = (words: readonly string[]): string[] => words.map(word => `${word} name`);

// --- Object Name ----------------------------------------------------------

type NameGen = (faker: Faker, persona: Persona, object: SeedObject) => string;

const OBJECT_NAME_ROWS: readonly HintRow<NameGen>[] = [
  { id: 'company', standard: ['account'], keywords: COMPANY_WORDS, generate: (_f, p) => p.company },
  {
    id: 'person',
    standard: ['contact', 'lead', 'individual', 'user'],
    keywords: PERSON_WORDS,
    generate: (_f, p) => fullName(p)
  },
  { id: 'product', standard: ['product2', 'asset'], keywords: PRODUCT_WORDS, generate: f => f.commerce.productName() },
  {
    id: 'deal',
    standard: ['opportunity', 'quote'],
    keywords: ['opportunity', 'deal', 'quote', 'proposal', 'contract', 'agreement'],
    generate: (f, p) => `${p.company} - ${f.commerce.productName()}`
  },
  {
    // Numbered, not named: "Invoice 000123".
    id: 'reference',
    keywords: [
      'order',
      'invoice',
      'payment',
      'receipt',
      'shipment',
      'delivery',
      'claim',
      'policy',
      'booking',
      'reservation',
      'transaction',
      'subscription'
    ],
    generate: (f, _p, o) => `${o.label} ${String(f.number.int({ min: 1, max: 999_999 })).padStart(6, '0')}`
  },
  {
    id: 'subject',
    keywords: [
      'case',
      'ticket',
      'issue',
      'incident',
      'request',
      'problem',
      'complaint',
      'inquiry',
      'task',
      'todo',
      'activity'
    ],
    generate: f => f.company.buzzPhrase()
  },
  {
    id: 'event',
    standard: ['campaign'],
    keywords: [
      'campaign',
      'promotion',
      'event',
      'webinar',
      'conference',
      'meeting',
      'appointment',
      'visit',
      'session',
      'workshop',
      'training',
      'program'
    ],
    generate: (f, _p, o) => `${f.date.month()} ${f.commerce.department()} ${o.label}`
  },
  {
    id: 'project',
    keywords: ['project', 'initiative', 'plan', 'goal', 'milestone'],
    generate: f => {
      const phrase = `${f.company.buzzAdjective()} ${f.company.buzzNoun()}`;
      return phrase.charAt(0).toUpperCase() + phrase.slice(1);
    }
  },
  {
    id: 'place',
    standard: ['location'],
    keywords: [
      'location',
      'site',
      'facility',
      'branch',
      'office',
      'store',
      'warehouse',
      'plant',
      'campus',
      'region',
      'territory',
      'hospital',
      'clinic',
      'school'
    ],
    generate: (f, _p, o) => `${f.location.city()} ${o.label}`
  },
  {
    id: 'address',
    keywords: ['address', 'building', 'residence', 'premises', 'parcel'],
    generate: f => f.location.streetAddress()
  },
  {
    id: 'vehicle',
    keywords: ['vehicle', 'car', 'truck', 'fleet'],
    generate: f => `${f.vehicle.manufacturer()} ${f.vehicle.model()}`
  },
  {
    id: 'title',
    keywords: ['article', 'document', 'solution', 'idea', 'knowledge', 'note', 'post', 'faq'],
    generate: f => f.company.catchPhrase()
  }
];

const GENERIC_NAME: NameGen = (f, _p, o) =>
  `${o.label} ${f.commerce.productAdjective()} ${f.number.int({ min: 1, max: 999 })}`;

const labelTokens = (label: string): string[] =>
  label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Standard objects by API name (language-neutral); custom objects by English words in the API name, then the label. */
function objectNameGen(object: SeedObject): NameGen {
  if (isStandard(object.name)) {
    return matchRow(OBJECT_NAME_ROWS, [], object.name.toLowerCase())?.generate ?? GENERIC_NAME;
  }
  const row =
    matchRow(OBJECT_NAME_ROWS, nameTokens(object.name)) ?? matchRow(OBJECT_NAME_ROWS, labelTokens(object.label));
  return row?.generate ?? GENERIC_NAME;
}

// --- Safe third-party-free values ------------------------------------------

/** Reserved example domain (RFC 2606). Generated emails, urls and domains never leave it. */
export const SEED_EMAIL_DOMAIN = 'example.com';
export const SEED_URL_HOST = `www.${SEED_EMAIL_DOMAIN}`;

const asciiLower = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();

export const safeEmail = (f: Faker, p: Persona): string =>
  `${asciiLower(p.firstName) || 'user'}.${asciiLower(p.lastName) || 'seed'}.${f.string.numeric({ length: 4, allowLeadingZeros: true })}@${SEED_EMAIL_DOMAIN}`;

export const safeUrl = (f: Faker): string =>
  `https://${SEED_URL_HOST}/${f.string.alphanumeric({ length: 8, casing: 'lower' })}`;

export const safeImageUrl = (f: Faker): string => `${safeUrl(f)}.png`;

export const safeDomain = (f: Faker): string =>
  `${f.string.alpha({ length: 8, casing: 'lower' })}.${SEED_EMAIL_DOMAIN}`;

/** `(NXX) 555-01NN`: the 555-01xx block is reserved for fictional use. */
export const safePhone = (f: Faker): string =>
  `(${f.number.int({ min: 201, max: 989 })}) 555-01${f.string.numeric({ length: 2, allowLeadingZeros: true })}`;

// --- Text -----------------------------------------------------------------

type TextGen = (faker: Faker, persona: Persona) => string;

const CODE: TextGen = f => f.string.alphanumeric({ length: 8, casing: 'upper' });
const PHRASE: TextGen = f => f.company.buzzPhrase();
const PARAGRAPH: TextGen = f =>
  Array.from({ length: f.number.int({ min: 1, max: 3 }) }, () => `${f.company.catchPhrase()}.`).join(' ');

const IMAGE_ROW: HintRow<TextGen> = {
  id: 'image',
  keywords: ['picture', 'image', 'photo', 'logo', 'thumbnail', 'avatar'],
  generate: f => safeImageUrl(f)
};

const TEXT_ROWS: readonly HintRow<TextGen>[] = [
  {
    id: 'firstName',
    standard: ['firstname'],
    keywords: ['first name', 'given name', 'forename'],
    generate: (_f, p) => p.firstName
  },
  {
    id: 'lastName',
    standard: ['lastname'],
    keywords: ['last name', 'family name', 'surname'],
    generate: (_f, p) => p.lastName
  },
  { id: 'middleName', standard: ['middlename'], keywords: ['middle name'], generate: f => f.person.middleName() },
  {
    id: 'fullName',
    keywords: ['full name', 'display name', 'owner name', 'manager name', ...withName(PERSON_WORDS)],
    generate: (_f, p) => fullName(p)
  },
  { id: 'prefix', standard: ['salutation'], keywords: ['prefix', 'salutation'], generate: f => f.person.prefix() },
  { id: 'suffix', standard: ['suffix'], keywords: ['suffix'], generate: f => f.person.suffix() },
  {
    id: 'jobTitle',
    standard: ['title'],
    keywords: ['job title', 'position', 'occupation', 'designation', 'role'],
    generate: f => f.person.jobTitle()
  },
  {
    id: 'department',
    standard: ['department', 'division'],
    keywords: ['department', 'division', 'team', 'unit'],
    generate: f => f.commerce.department()
  },
  {
    id: 'company',
    standard: ['company', 'companyname'],
    keywords: [...COMPANY_WORDS, ...withName(COMPANY_WORDS)],
    generate: (_f, p) => p.company
  },
  { id: 'product', keywords: withName(PRODUCT_WORDS), generate: f => f.commerce.productName() },
  {
    id: 'postalCode',
    standard: ['postalcode'],
    keywords: ['zip', 'zipcode', 'zip code', 'postal code', 'postcode'],
    generate: f => f.location.zipCode()
  },
  {
    id: 'street',
    standard: ['street'],
    keywords: ['street', 'address line', 'address'],
    generate: f => f.location.streetAddress()
  },
  { id: 'city', standard: ['city'], keywords: ['city', 'town'], generate: f => f.location.city() },
  { id: 'state', standard: ['state'], keywords: ['state', 'province', 'region'], generate: f => f.location.state() },
  { id: 'country', standard: ['country'], keywords: ['country', 'nation'], generate: f => f.location.country() },
  { id: 'county', standard: ['county'], keywords: ['county', 'district'], generate: f => f.location.county() },
  IMAGE_ROW,
  {
    id: 'username',
    standard: ['alias'],
    keywords: ['username', 'login', 'handle', 'nickname', 'alias'],
    generate: f => f.internet.username()
  },
  { id: 'domain', keywords: ['domain', 'hostname'], generate: f => safeDomain(f) },
  { id: 'iban', keywords: ['iban'], generate: f => f.finance.iban() },
  { id: 'routing', keywords: ['routing number'], generate: f => f.finance.routingNumber() },
  { id: 'bic', keywords: ['swift', 'bic'], generate: f => f.finance.bic() },
  { id: 'currencyCode', keywords: ['currency code'], generate: f => f.finance.currencyCode() },
  { id: 'vin', keywords: ['vin'], generate: f => f.vehicle.vin() },
  { id: 'make', keywords: ['make'], generate: f => f.vehicle.manufacturer() },
  { id: 'model', keywords: ['model'], generate: f => f.vehicle.model() },
  { id: 'language', keywords: ['language'], generate: f => f.location.language().name },
  { id: 'timeZone', keywords: ['timezone', 'time zone'], generate: f => f.location.timeZone() },
  { id: 'color', keywords: ['color', 'colour'], generate: f => f.color.human() },
  {
    id: 'identifier',
    standard: ['accountnumber', 'sic', 'tickersymbol'],
    keywords: ['code', 'sku', 'number', 'reference', 'ref', 'serial', 'identifier', 'id'],
    generate: CODE
  },
  {
    id: 'paragraph',
    standard: ['description'],
    keywords: ['description', 'comment', 'note', 'summary', 'detail', 'remark', 'reason'],
    generate: PARAGRAPH
  },
  {
    id: 'shortText',
    standard: ['subject', 'site'],
    keywords: ['subject', 'headline', 'topic'],
    generate: PHRASE
  }
];

/** Standard `Title` is a job title only where a person has one. Elsewhere it names a document or article. */
const JOB_TITLE_OBJECTS: ReadonlySet<string> = new Set(['contact', 'lead', 'user']);

function textGen(field: SeedField, object: SeedObject): TextGen {
  // 1. Standard API names.
  const standard = standardKey(field);
  if (standard === 'title' && !JOB_TITLE_OBJECTS.has(object.name.toLowerCase())) return PHRASE;
  const byStandard = standard !== undefined ? matchRow(TEXT_ROWS, [], standard) : undefined;
  if (byStandard) return byStandard.generate;
  // 2. Metadata: rich/long text, unique ids and tiny fields.
  if (field.kind === 'textarea') return PARAGRAPH;
  if (field.unique || (field.length !== undefined && field.length <= SHORT_TEXT_LENGTH)) return CODE;
  // 3. English keywords on the API name, a minor fallback for custom fields.
  return matchRow(TEXT_ROWS, nameTokens(field.name))?.generate ?? PHRASE;
}

const isImageField = (field: SeedField): boolean => matchRow([IMAGE_ROW], nameTokens(field.name)) !== undefined;

// --- Numbers --------------------------------------------------------------

interface NumberSpan {
  min: number;
  max: number;
  /** Add the reference year to both ends (for years). */
  fromRefYear?: boolean;
}

const NUMBER_ROWS: readonly HintRow<NumberSpan>[] = [
  {
    id: 'percentage',
    standard: ['probability'],
    keywords: ['percent', 'pct', 'percentage', 'rate', 'ratio', 'share'],
    generate: { min: 0, max: 100 }
  },
  { id: 'year', keywords: ['year'], generate: { min: -60, max: 5, fromRefYear: true } },
  { id: 'age', keywords: ['age'], generate: { min: 18, max: 90 } },
  {
    id: 'rating',
    keywords: ['rating', 'score', 'star', 'grade', 'level', 'tier'],
    generate: { min: 1, max: 5 }
  },
  {
    id: 'employees',
    standard: ['numberofemployees'],
    keywords: ['employee'],
    generate: { min: 1, max: 50_000 }
  },
  {
    id: 'count',
    keywords: ['count', 'quantity', 'qty', 'unit', 'seat', 'headcount', 'stock', 'inventory'],
    generate: { min: 1, max: 500 }
  },
  {
    id: 'smallMoney',
    keywords: ['price', 'fee', 'cost', 'tax', 'discount', 'shipping'],
    generate: { min: 5, max: 5_000 }
  },
  {
    id: 'largeMoney',
    standard: ['annualrevenue', 'amount'],
    keywords: ['amount', 'revenue', 'budget', 'salary', 'value', 'balance', 'premium', 'income'],
    generate: { min: 10_000, max: 1_000_000 }
  },
  {
    id: 'measure',
    keywords: ['size', 'area', 'length', 'width', 'height', 'weight', 'distance', 'duration', 'volume', 'capacity'],
    generate: { min: 1, max: 1_000 }
  }
];

interface NumberRange {
  min: number;
  max: number;
  /** Fraction digits; 0 means whole numbers. */
  scale: number;
}

// Also matches standard parts such as BillingLatitude and MailingLongitude.
const LATITUDE_RE = /latitude(__s)?$/i;
const LONGITUDE_RE = /longitude(__s)?$/i;
const COORDINATE_RE = /(latitude|longitude)(__s)?$/i;

/** A plausible range from the field's type and digits, then (as a fallback) its name, clamped to what the field allows. */
function numberRange(field: SeedField, refYear: number): NumberRange {
  const scale = field.kind === 'int' ? 0 : (field.scale ?? 2);
  const intDigits = Math.min((field.precision ?? 18) - scale, SAFE_INTEGER_DIGITS);
  const limit = intDigits > 0 ? 10 ** intDigits - 1 : 0;
  // No integer digits (precision == scale): fractions only, strictly below 1.
  if (intDigits <= 0 && scale > 0) {
    const digits = Math.min(scale, MAX_FRACTION_DIGITS);
    return { min: 0, max: 1 - 10 ** -digits, scale };
  }

  let [min, max] = [1, 10_000];
  if (LATITUDE_RE.test(field.name)) [min, max] = [-90, 90];
  else if (LONGITUDE_RE.test(field.name)) [min, max] = [-180, 180];
  else if (field.kind === 'percent') [min, max] = [0, 100];
  else if (field.kind === 'currency') [min, max] = [100, 1_000_000];
  else if (field.unique) [min, max] = [1, limit];
  else {
    // Standard names, then English keywords, only when the metadata says nothing.
    const span = matchRow(NUMBER_ROWS, nameTokens(field.name), standardKey(field))?.generate;
    if (span) {
      const offset = span.fromRefYear ? refYear : 0;
      [min, max] = [span.min + offset, span.max + offset];
    }
  }

  max = Math.min(max, limit);
  min = Math.min(Math.max(min, -limit), max);
  return { min, max, scale };
}

// --- Dates ----------------------------------------------------------------

type DateKind = 'birth' | 'past' | 'future';

const DATE_ROWS: readonly HintRow<DateKind>[] = [
  { id: 'birth', standard: ['birthdate'], keywords: ['birth', 'dob', 'birthday'], generate: 'birth' },
  {
    id: 'past',
    standard: ['startdate'],
    keywords: [
      'created',
      'opened',
      'start',
      'started',
      'begin',
      'hire',
      'hired',
      'join',
      'joined',
      'signed',
      'ordered',
      'issued',
      'purchase'
    ],
    generate: 'past'
  },
  {
    id: 'future',
    standard: ['closedate', 'enddate', 'activitydate'],
    keywords: ['close', 'due', 'expire', 'expiry', 'expiration', 'renewal', 'end', 'deadline', 'next', 'scheduled'],
    generate: 'future'
  }
];

/** `Hire_Date__c` -> `['hire']`: the type word says nothing about when. */
function dateTokens(apiName: string): string[] {
  const tokens = nameTokens(apiName);
  while (tokens.length > 1 && ['date', 'time', 'datetime'].includes(tokens[tokens.length - 1])) tokens.pop();
  return tokens;
}

function numberValue(faker: Faker, field: SeedField): number {
  const { min, max, scale } = numberRange(field, faker.defaultRefDate().getUTCFullYear());
  if (scale === 0) return faker.number.int({ min: Math.ceil(min), max: Math.floor(max) });
  return faker.number.float({ min, max, fractionDigits: Math.min(scale, MAX_FRACTION_DIGITS) });
}

function dateValue(faker: Faker, field: SeedField): Date {
  const kind = matchRow(DATE_ROWS, dateTokens(field.name), standardKey(field))?.generate;
  if (kind === 'birth') return faker.date.birthdate();
  const now = faker.defaultRefDate().getTime();
  if (kind === 'past') return faker.date.between({ from: now - 730 * DAY_MS, to: now });
  if (kind === 'future') return faker.date.between({ from: now, to: now + 365 * DAY_MS });
  return faker.date.between({ from: now - 730 * DAY_MS, to: now + 365 * DAY_MS });
}

/**
 * One raw value for a field, from its type and limits first, then standard API
 * names, then (as a fallback) English name keywords. `undefined` leaves the
 * field to the org. The sanitizer still coerces it (length, picklist,
 * dependent values).
 */
export function fakeValue(
  faker: Faker,
  field: SeedField,
  object: SeedObject,
  persona: Persona = createPersona(faker)
): unknown {
  const picklist = field.picklistValues ?? [];
  switch (field.kind) {
    case 'string':
    case 'textarea':
      if (field.richText) return `<p>${PARAGRAPH(faker, persona)}</p>`;
      return field.name === 'Name'
        ? objectNameGen(object)(faker, persona, object)
        : textGen(field, object)(faker, persona);
    case 'email':
      return safeEmail(faker, persona);
    case 'phone':
      return safePhone(faker);
    case 'url':
      return isImageField(field) ? safeImageUrl(faker) : safeUrl(faker);
    case 'picklist':
      return picklist.length > 0 ? faker.helpers.arrayElement(picklist) : undefined;
    case 'multipicklist':
      return picklist.length > 0
        ? faker.helpers.arrayElements(picklist, { min: 1, max: Math.min(3, picklist.length) }).join(';')
        : undefined;
    case 'boolean':
      return faker.datatype.boolean();
    case 'int':
    case 'double':
    case 'currency':
    case 'percent':
      return numberValue(faker, field);
    case 'date':
    case 'datetime':
      return dateValue(faker, field).toISOString();
    case 'time':
      return faker.date.anytime().toISOString().slice(11, 19);
  }
}

/**
 * The object as one record type sees it: picklists hold only that type's values, and an
 * optional picklist left with none is dropped. Without narrowed values it is the object itself.
 */
export function recordTypeView(object: SeedObject, recordTypeId: string | undefined): SeedObject {
  const narrowed = recordTypeId ? object.recordTypePicklists?.[recordTypeId] : undefined;
  if (!narrowed) return object;
  const fields = object.fields.flatMap(f => {
    const values = narrowed[f.name];
    if (!values) return [f];
    return values.length === 0 && !f.required ? [] : [{ ...f, picklistValues: values }];
  });
  return { ...object, fields };
}

/** One raw record for an object: optional fields are sometimes left blank. */
export function fakeRecord(faker: Faker, object: SeedObject): SeedRecord {
  const persona = createPersona(faker);
  const record: SeedRecord = {};
  // A coordinate pair (X__Latitude__s / X__Longitude__s) is blanked together or not at all.
  const pairBlank = new Map<string, boolean>();
  for (const field of object.fields) {
    if (!field.required && field.name !== 'Name') {
      const pair = COORDINATE_RE.test(field.name) ? field.name.replace(COORDINATE_RE, '') : undefined;
      if (pair !== undefined) {
        if (!pairBlank.has(pair)) pairBlank.set(pair, faker.number.float() < BLANK_RATIO);
        if (pairBlank.get(pair)) continue;
      } else if (faker.number.float() < BLANK_RATIO) continue;
    }
    record[field.name] = fakeValue(faker, field, object, persona);
  }
  return record;
}

/**
 * New values for some fields (picklists, or fields the org reported as duplicated) of a row the org rejected. Draws again
 * (a few times) if a value comes out the same; dependent picklists stay valid
 * under their controller. Only the named fields are returned. `seenKeys` is the run's set for
 * this object (from {@link GenerateOptions.seenKeysByObject}): the row's own old key is lifted
 * out while it is re-checked, so an unchanged key passes but a clash with another row does not.
 */
export function regeneratePicklists(
  faker: Faker,
  object: SeedObject,
  row: SeedRecord,
  fields: string[],
  seenKeys: Set<string> = new Set()
): SeedRecord {
  object = recordTypeView(object, row.RecordTypeId as string | undefined);
  const ownKeys = dedupeKeys(object, row);
  const picklists = object.fields.filter(f => fields.includes(f.name));
  let next: SeedRecord = {};
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const draft: SeedRecord = { ...row };
    for (const f of picklists) {
      const value = fakeValue(faker, f, object);
      if (value !== undefined) draft[f.name] = value as SeedRecord[string];
    }
    ownKeys.forEach(k => seenKeys.delete(k));
    const [clean] = sanitizeRecords(object, [draft], seenKeys, () => faker.number.float());
    // Rejected: the row keeps its old key.
    if (!clean) ownKeys.forEach(k => seenKeys.add(k));
    next = {};
    for (const f of picklists)
      if (clean && hasOwn(clean, f.name) && clean[f.name] !== undefined) next[f.name] = clean[f.name];
    if (picklists.some(f => next[f.name] !== row[f.name])) break;
  }
  return next;
}

export interface GenerateOptions {
  /** Repeatable output (tests). */
  seed?: number;
  /** Salesforce locale to generate in, e.g. `de_DE`. Supplied by the caller. Falls back to English. */
  locale?: string;
  /** Called for each object that ends with fewer records than requested. */
  onShortfall?: (objectName: string, requested: number, produced: number) => void;
  /** Filled with each object's run-level dedupe keys, for {@link regeneratePicklists}. */
  seenKeysByObject?: Map<string, Set<string>>;
}

/**
 * Sample records per object with faker, in-process: nothing to install, works
 * in any JS host. Scalar fields only; lookups are wired by the writer, which
 * sees every parent (generated now, or already in the org). Each record goes
 * through the sanitizer; one that fails it (e.g. collides on a unique field)
 * is retried a few times, then dropped, so an object can get fewer than asked.
 */
export function generateSeedRecords(
  objects: SeedObject[],
  counts: ReadonlyMap<string, number>,
  logger: ILogger,
  options: GenerateOptions = {}
): Map<string, SeedRecord[]> {
  const faker = createFaker(options.seed, options.locale);
  const records = new Map<string, SeedRecord[]>();

  for (const object of objects) {
    const count = counts.get(object.name) ?? 0;
    const seenKeys = new Set<string>();
    options.seenKeysByObject?.set(object.name, seenKeys);
    const out: SeedRecord[] = [];
    const recordTypes = object.recordTypeIds ?? [];
    for (let i = 0; i < count; i++) {
      // Same pick as the writer (`index % n` over the output), so a row's picklists match its record type.
      const rt = recordTypes.length > 0 ? recordTypes[out.length % recordTypes.length] : undefined;
      const view = recordTypeView(object, rt);
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const [clean] = sanitizeRecords(view, [fakeRecord(faker, view)], seenKeys, () => faker.number.float());
        if (clean) {
          if (rt) clean.RecordTypeId = rt;
          out.push(clean);
          break;
        }
      }
    }
    if (out.length < count) {
      logger.warn(`${object.name}: generated ${out.length} of ${count} requested record(s)`);
      options.onShortfall?.(object.name, count, out.length);
    }
    records.set(object.name, out);
  }
  logger.info(`Generated sample data for ${records.size} object(s) (locale ${resolveFakerLocale(options.locale)})`);
  return records;
}
