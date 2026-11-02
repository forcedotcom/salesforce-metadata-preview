import { SeedField, SeedObject, SeedRecord } from './seedTypes';

/** Sentinel: the value can't be made valid for the field, so the field is dropped. */
const INVALID = Symbol('invalid');
type Coerced = unknown | typeof INVALID;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z?$/;

/**
 * Parse a number from text in any common locale: full-width digits, currency
 * symbols and spaces are dropped; when both `.` and `,` appear, the last one is
 * the decimal mark (`1.234,56` and `1,234.56`); a lone `,` followed by one or
 * two digits is a decimal comma (`3,5`), otherwise a thousands mark.
 */
function parseLocaleNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  let text = String(value)
    .normalize('NFKC')
    .replace(/[^\d.,+-]/g, '');
  const lastDot = text.lastIndexOf('.');
  const lastComma = text.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    text = text.split(thousands).join('').replace(decimal, '.');
  } else if (lastComma >= 0) {
    text =
      /,\d{1,2}$/.test(text) && text.indexOf(',') === lastComma ? text.replace(',', '.') : text.split(',').join('');
  }
  return text === '' ? NaN : Number(text);
}

function coerceNumber(value: unknown, field: SeedField): Coerced {
  const n = parseLocaleNumber(value);
  // Past 2^53, JSON.parse already rounded it, so distinct values may have collapsed.
  if (!Number.isFinite(n) || !Number.isSafeInteger(Math.trunc(n))) return INVALID;
  if (field.kind === 'int') return Math.round(n);
  const scale = field.scale ?? 2;
  const rounded = Number(n.toFixed(scale));
  if (field.precision !== undefined) {
    const maxIntDigits = field.precision - scale;
    if (Math.trunc(Math.abs(rounded)).toString().length > maxIntDigits) return INVALID;
  }
  return rounded;
}

const fold = (s: string): string => s.normalize('NFKC').trim().toLowerCase();

function matchPicklist(value: string, allowed: string[]): string | undefined {
  return allowed.find(a => a === value) ?? allowed.find(a => fold(a) === fold(value));
}

/** Words for yes/no in common languages. Booleans from the generator are real booleans; this covers text from elsewhere. */
const TRUE_WORDS = new Set([
  'true',
  't',
  'yes',
  'y',
  '1',
  'ja',
  'oui',
  'si',
  'sí',
  'sim',
  'sì',
  'はい',
  '真',
  '是',
  '예'
]);
const FALSE_WORDS = new Set([
  'false',
  'f',
  'no',
  'n',
  '0',
  'nein',
  'non',
  'nao',
  'não',
  'いいえ',
  '偽',
  '否',
  '아니요'
]);

/** Coerce one generated value to what the REST API accepts for the field. */
export function coerceValue(value: unknown, field: SeedField): Coerced {
  if (value === null || value === undefined || value === '') return INVALID;
  const text = String(value).trim();

  switch (field.kind) {
    case 'string':
    case 'textarea':
    case 'phone':
      return field.length ? text.slice(0, field.length) : text;
    case 'email':
      return EMAIL_RE.test(text) && (!field.length || text.length <= field.length) ? text : INVALID;
    case 'url': {
      const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
      return !field.length || url.length <= field.length ? url : INVALID;
    }
    case 'picklist':
      return matchPicklist(text, field.picklistValues ?? []) ?? INVALID;
    case 'multipicklist': {
      const picked = [
        ...new Set(
          text
            .split(';')
            .map(v => matchPicklist(v.trim(), field.picklistValues ?? []))
            .filter((v): v is string => !!v)
        )
      ];
      return picked.length > 0 ? picked.join(';') : INVALID;
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : INVALID;
      if (TRUE_WORDS.has(fold(text))) return true;
      if (FALSE_WORDS.has(fold(text))) return false;
      return INVALID;
    case 'int':
    case 'double':
    case 'currency':
    case 'percent':
      return coerceNumber(value, field);
    case 'date': {
      const d = new Date(text);
      return Number.isNaN(d.getTime()) ? INVALID : d.toISOString().slice(0, 10);
    }
    case 'datetime': {
      const d = new Date(text);
      return Number.isNaN(d.getTime()) ? INVALID : d.toISOString();
    }
    case 'time': {
      const m = text.match(TIME_RE);
      if (!m) return INVALID;
      const [, hh, mm, ss = '00', ms = '0'] = m;
      if (Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) return INVALID;
      return `${hh}:${mm}:${ss}.${ms.padEnd(3, '0')}Z`;
    }
  }
}

/**
 * Keep a dependent picklist value only where its controller's value allows it.
 * An invalid one is swapped for the first value valid under the controller, or
 * dropped (also when the controller is unset). Multi-select keeps the valid subset.
 */
function fixDependents(clean: SeedRecord, fields: SeedField[]): void {
  for (const field of fields) {
    if (!field.controller || !field.validFor || clean[field.name] === undefined) continue;
    const control = clean[field.controller];
    const allowed = (value: string): boolean =>
      control !== undefined && (field.validFor![value] ?? []).includes(String(control));
    const picked = String(clean[field.name]).split(';').filter(allowed);
    const fallback = (field.picklistValues ?? []).find(allowed);
    if (picked.length > 0) clean[field.name] = picked.join(';');
    else if (fallback !== undefined) clean[field.name] = fallback;
    else delete clean[field.name];
  }
}

/** A fallback for a required field left out or invalid, when one is safe. */
function requiredFallback(field: SeedField): Coerced {
  if (field.kind === 'picklist' || field.kind === 'multipicklist') return field.picklistValues?.[0] ?? INVALID;
  if (field.kind === 'boolean') return false;
  return INVALID;
}

/**
 * Turn raw generated records into insertable ones: drop unknown keys (incl. any
 * lookup or Id), coerce each value, keep dependent picklists valid under
 * their controller, and drop a record that still misses a required field. Then dedupe on unique fields plus Name, like
 * data-seed's `duplicateCheck`. `seenKeys` carries across batches.
 */
export function sanitizeRecords(object: SeedObject, raw: SeedRecord[], seenKeys = new Set<string>()): SeedRecord[] {
  const byName = new Map(object.fields.map(f => [f.name.toLowerCase(), f]));
  const dedupeFields = object.fields.filter(f => f.unique || f.name === 'Name').map(f => f.name);
  const out: SeedRecord[] = [];

  for (const record of raw) {
    const clean: SeedRecord = {};
    for (const [key, value] of Object.entries(record)) {
      const field = byName.get(key.toLowerCase());
      if (!field) continue;
      const coerced = coerceValue(value, field);
      if (coerced !== INVALID) clean[field.name] = coerced;
    }

    for (const field of object.fields) {
      if (!field.required || field.name in clean) continue;
      const fallback = requiredFallback(field);
      if (fallback !== INVALID) clean[field.name] = fallback;
    }
    fixDependents(clean, object.fields);
    const complete = object.fields.every(f => !f.required || f.name in clean);
    if (!complete || Object.keys(clean).length === 0) continue;

    const keys = dedupeFields.filter(f => clean[f] !== undefined).map(f => `${f}=${String(clean[f]).toLowerCase()}`);
    if (keys.some(k => seenKeys.has(k))) continue;
    keys.forEach(k => seenKeys.add(k));
    out.push(clean);
  }
  return out;
}
