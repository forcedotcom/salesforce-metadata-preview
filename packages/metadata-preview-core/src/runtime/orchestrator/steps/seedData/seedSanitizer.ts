import { SeedField, SeedObject, SeedRecord } from './seedTypes';

/** Sentinel: the value can't be made valid for the field, so the field is dropped. */
const INVALID = Symbol('invalid');
type Coerced = unknown | typeof INVALID;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z?$/;

// Locale-aware parsing (locale numbers like '1.234,56 EUR', full-width digits,
// localized yes/no words, case-insensitive picklist labels) was removed in the
// PR 78 review: the generator emits typed values. Restore it from git history
// if non-generated inputs ever need it.

function coerceNumber(value: unknown, field: SeedField): Coerced {
  const n = Number(value);
  // Past 2^53, JSON.parse already rounded it, so distinct values may have collapsed.
  if (!Number.isFinite(n) || !Number.isSafeInteger(Math.trunc(n))) return INVALID;
  if (field.kind === 'int') {
    const rounded = Math.round(n);
    return field.precision !== undefined && String(Math.abs(rounded)).length > field.precision ? INVALID : rounded;
  }
  const scale = field.scale ?? 2;
  const rounded = Number(n.toFixed(scale));
  if (field.precision !== undefined) {
    const maxIntDigits = field.precision - scale;
    // |v| < 1 has no integer digits (so Number(p,p) accepts it), not the '0' that toString gives.
    const whole = Math.trunc(Math.abs(rounded));
    const intDigits = whole === 0 ? 0 : String(whole).length;
    if (intDigits > maxIntDigits) return INVALID;
  }
  return rounded;
}

/** Own-property check: keys such as `constructor` or `__proto__` must not hit the prototype. */
export const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

const matchPicklist = (value: string, allowed: string[]): string | undefined => allowed.find(a => a === value);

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
      if (text === 'true') return true;
      if (text === 'false') return false;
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

/** Deterministic default random source (mulberry32), so sanitizing is repeatable without an injected one. */
function defaultRandom(): () => number {
  let a = 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Keep a dependent picklist value only where its controller's value allows it.
 * An invalid one is swapped for a random value valid under the controller
 * (from `random`), or dropped (also when the controller is unset). Multi-select
 * keeps the valid subset. Passes repeat until stable, so a chain A -> B -> C
 * ends consistent whatever the describe order; each pass fixes at least one
 * more link, so the number of dependent fields bounds the passes.
 */
function fixDependents(clean: SeedRecord, fields: SeedField[], random: () => number): void {
  const dependents = fields.filter(f => f.controller && f.validFor);
  for (let pass = 0; pass <= dependents.length; pass++) {
    let changed = false;
    for (const field of dependents) {
      if (clean[field.name] === undefined) continue;
      const control = clean[field.controller!];
      const allowed = (value: string): boolean =>
        control !== undefined &&
        (hasOwn(field.validFor!, value) ? field.validFor![value] : []).includes(String(control));
      const current = String(clean[field.name]);
      const picked = current.split(';').filter(allowed);
      if (picked.length > 0) {
        const next = picked.join(';');
        if (next !== current) {
          clean[field.name] = next;
          changed = true;
        }
        continue;
      }
      const candidates = (field.picklistValues ?? []).filter(allowed);
      if (candidates.length > 0) clean[field.name] = candidates[Math.floor(random() * candidates.length)];
      else delete clean[field.name];
      changed = true;
    }
    if (!changed) return;
  }
}

/** A fallback for a required field left out or invalid, when one is safe. */
function requiredFallback(field: SeedField): Coerced {
  if (field.kind === 'picklist' || field.kind === 'multipicklist') return field.picklistValues?.[0] ?? INVALID;
  if (field.kind === 'boolean') return false;
  return INVALID;
}

/** The dedupe keys of one record: its unique fields plus Name, lower-cased. */
export function dedupeKeys(object: SeedObject, record: SeedRecord): string[] {
  return object.fields
    .filter(f => f.unique || f.name === 'Name')
    .filter(f => record[f.name] !== undefined)
    .map(f => `${f.name}=${String(record[f.name]).toLowerCase()}`);
}

/**
 * Turn raw generated records into insertable ones: drop unknown keys (incl. any
 * lookup or Id), coerce each value, keep dependent picklists valid under
 * their controller, and drop a record that still misses a required field. Then dedupe on unique fields plus Name, like
 * data-seed's `duplicateCheck`. `seenKeys` carries across batches. `random` picks dependent picklist fallbacks.
 */
export function sanitizeRecords(
  object: SeedObject,
  raw: SeedRecord[],
  seenKeys = new Set<string>(),
  random: () => number = defaultRandom()
): SeedRecord[] {
  const byName = new Map(object.fields.map(f => [f.name.toLowerCase(), f]));
  // Junction and lookup-only objects have no scalars to generate; the writer fills their references.
  const hasReferences = object.references.length > 0 || (object.userReferences?.length ?? 0) > 0;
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
      if (!field.required || hasOwn(clean, field.name)) continue;
      const fallback = requiredFallback(field);
      if (fallback !== INVALID) clean[field.name] = fallback;
    }
    fixDependents(clean, object.fields, random);
    const complete = object.fields.every(f => !f.required || hasOwn(clean, f.name));
    if (!complete || (Object.keys(clean).length === 0 && !hasReferences)) continue;

    // Dedupe is per run only, on purpose: the data is generated dummy data, so the org is not
    // read for existing unique or external-id values.
    const keys = dedupeKeys(object, clean);
    if (keys.some(k => seenKeys.has(k))) continue;
    keys.forEach(k => seenKeys.add(k));
    out.push(clean);
  }
  return out;
}
