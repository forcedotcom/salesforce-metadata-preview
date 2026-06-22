/**
 * Escape a value for safe interpolation into a single-quoted SOQL string
 * literal. Backslash must be escaped before the quote, otherwise a trailing
 * backslash in the input would escape the closing quote and let the value break
 * out of the literal.
 */
export const escapeSoql = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
