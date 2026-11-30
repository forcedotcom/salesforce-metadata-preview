/**
 * Formats a timeout duration in milliseconds to a user-friendly string
 * @param milliseconds - The timeout duration in milliseconds
 * @returns A formatted string like "3 minutes", "2 minutes 30 seconds", or "45 seconds"
 */
export function formatTimeout(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60000);
  const seconds = Math.floor((milliseconds % 60000) / 1000);

  if (minutes > 0) {
    let result = `${minutes} minute${minutes > 1 ? 's' : ''}`;
    if (seconds > 0) {
      result += ` ${seconds} second${seconds > 1 ? 's' : ''}`;
    }
    return result;
  } else {
    return `${seconds} second${seconds > 1 ? 's' : ''}`;
  }
}

/**
 * Converts a 15-character Salesforce ID to its 18-character equivalent.
 * The 18-character version includes a 3-character checksum suffix for case-insensitive uniqueness.
 *
 * @param id - Salesforce ID (15 or 18 characters)
 * @returns 18-character Salesforce ID
 * @throws Error if ID is not 15 or 18 characters
 */
export function convertTo18CharId(id: string): string {
  if (id.length === 18) {
    return id;
  }

  if (id.length !== 15) {
    throw new Error(`Invalid Salesforce ID length: ${id.length}. Expected 15 or 18 characters.`);
  }

  const CHECKSUM_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
  let suffix = '';

  // Process ID in 3 chunks of 5 characters
  for (let i = 0; i < 3; i++) {
    let bitmask = 0;

    // Check each character in the chunk
    for (let j = 0; j < 5; j++) {
      const char = id.charAt(i * 5 + j);
      // Set bit if character is uppercase letter
      if (char >= 'A' && char <= 'Z') {
        bitmask += 1 << j;
      }
    }

    // Convert bitmask to checksum character
    suffix += CHECKSUM_CHARS.charAt(bitmask);
  }

  return id + suffix;
}

/**
 * Converts an 18-character Salesforce ID to its 15-character form by dropping
 * the 3-character case-insensitive checksum suffix. A 15-character ID is
 * returned unchanged.
 *
 * The `PreviewOrgInfo` Tooling API requires the 15-character form for its
 * `SourceOrg` and `User` fields; the 18-character form is rejected with a
 * misleading `FIELD_INTEGRITY_EXCEPTION: "Cannot create a preview org for a
 * different organization or user"`.
 *
 * @param id - Salesforce ID (15 or 18 characters)
 * @returns 15-character Salesforce ID
 * @throws Error if ID is not 15 or 18 characters
 */
export function convertTo15CharId(id: string): string {
  if (id.length === 15) {
    return id;
  }

  if (id.length !== 18) {
    throw new Error(`Invalid Salesforce ID length: ${id.length}. Expected 15 or 18 characters.`);
  }

  return id.substring(0, 15);
}

/** Replacement token written in place of any secret this scrubber matches. */
const REDACTED = 'REDACTED';

/**
 * Patterns for session tokens that an `@salesforce/core` / jsforce error message
 * could embed. We don't log tokens ourselves, but {@link scrubSecrets} forwards
 * library error messages verbatim and those are out of our control, so these
 * cover the realistic shapes a token can take if a library ever echoes a
 * request line, auth URL, or header into a message:
 *   - `access_token=<token>` / `refresh_token=<token>` — OAuth/refresh URL query params
 *   - `sid=<token>`          — frontdoor URL query param (a live session id)
 *   - `Authorization: Bearer <token>` / `Bearer <token>` — an echoed auth header
 * Each keeps the leading key so the redaction is self-describing in logs.
 */
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/((?:access|refresh)_token=)[^&\s"']+/gi, `$1${REDACTED}`],
  [/(\bsid=)[^&\s"']+/gi, `$1${REDACTED}`],
  // Salesforce session ids embed `!`, `.`, `+`, `/`, `=`, so the Bearer value
  // charset is wider than a typical word — stop only at whitespace/quote/paren.
  [/(\bBearer\s+)[^\s"')]+/gi, `$1${REDACTED}`]
];

/**
 * Redact session tokens from a free-text string before it is logged.
 *
 * @param value - the message to sanitize
 * @returns the message with any matched token replaced by `REDACTED`
 */
export function scrubSecrets(value: string): string {
  return SECRET_PATTERNS.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), value);
}

/** Message of an unknown thrown value: `error.message` for an Error, else its string form. */
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
