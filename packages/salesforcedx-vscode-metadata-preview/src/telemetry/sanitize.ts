/**
 * PII safeguards for telemetry. This is the ONE place free-text can appear in
 * telemetry (exception messages and any exception-context property values), so
 * it is deliberately aggressive: it over-scrubs rather than risk leaking a
 * path, username, org host, email, or Salesforce ID. Outcome/lifecycle events
 * never route through here — they carry only enums, booleans, codes, numeric
 * measurements, and deliberate non-personal identifiers (`projectId`, org IDs)
 * stamped structurally, never parsed out of free text.
 *
 * Hardened superset of the sister repo's single path regex: it also strips
 * emails, URLs, 15/18-char Salesforce IDs, absolute paths whose directory
 * segments contain SPACES (e.g. `/Users/John Doe/...` or
 * `/Volumes/Client Work/...`), which the naive `[\\/][^\s]+` pattern leaks
 * after the first space, plus bare metadata filenames and Salesforce API /
 * component names cited on their own.
 */

/** Max length of a sanitized message; App Insights truncates anyway. */
const MAX_MESSAGE_LENGTH = 500;

// Upper bound on the RAW input the regex chain is allowed to see. Several
// patterns (notably METADATA_FILE) can backtrack super-linearly, so running the
// chain on an unbounded string lets a pathological error message (e.g. thousands
// of dotted tokens) pin the extension host's event loop. Bounding the input up
// front makes the whole scrub cost bounded regardless of input size. A generous
// multiple of the output cap: replacements only ever SHRINK text and the final
// output is capped to MAX_MESSAGE_LENGTH anyway, so this changes nothing for any
// realistic message while closing the ReDoS vector.
const MAX_SANITIZE_INPUT_LENGTH = MAX_MESSAGE_LENGTH * 4;

// Order matters: emails and URLs first (they embed `@`, `.`, `/`), then
// space-bearing home paths, then generic paths, then bare Salesforce IDs.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL =
  /\b(?:https?:\/\/|www\.)\S+|\b[A-Za-z0-9.-]+\.(?:my\.salesforce\.com|lightning\.force\.com|salesforce\.com|force\.com)(?:[/?#]\S*)?/gi;
// Home-directory paths whose username segment may contain spaces. `[^/\\\n]+`
// stops at the NEXT separator, so it captures `John Doe` but not the rest of
// the sentence. Covers POSIX (`/Users/…`, `/home/…`) and Windows
// (`C:\Users\…`).
const HOME_PATH = /(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^/\\\n]+/gi;
// Generic absolute / home-tilde / RELATIVE paths, tolerating spaces in INTERIOR
// segments. An optional leading segment `[^\s/\\]+` (which also covers a `C:`
// drive or a `~`) then a separator, then zero or more space-bearing interior
// segments (each `[^/\\\n]*` bounded by a following separator, so a segment
// like `Client Work` or `Jane Smith` is consumed whole), then a terminal
// segment `[^\s/\\][^\s]*` that stops at the first space. The optional leading
// segment is what scrubs a leading-RELATIVE path (`ClientAcme/features/Secret.cls`):
// without it the pattern started at the first separator and leaked the first
// segment (`ClientAcme`). Stopping the TERMINAL segment at whitespace is
// deliberate: it preserves trailing prose after a path (`/var/tmp/output.log
// entry` keeps `entry`), the one case that is genuinely ambiguous with a spaced
// filename. Interior directory names — the common PII vector (usernames, client
// folders) — no longer leak.
const GENERIC_PATH = /(?:[^\s/\\]+)?[\\/](?:[^/\\\n]*[\\/])*[^\s/\\][^\s]*/g;
// Bare metadata filenames cited without a path (a full path is scrubbed above):
// e.g. `MyFlow.flow-meta.xml`, `Foo.cls`. Over-scrub of a prose `word.ext` is
// acceptable — we never risk leaking a real filename.
const METADATA_FILE =
  /\b[\w-]+(?:\.[\w-]+)*\.(?:cls|trigger|flow|page|cmp|app|object|field|labels|permissionset|profile|layout|tab|xml|js|ts|html|css|json|resource|svg|png)\b/gi;
// Salesforce API / component names — e.g. `MySecret__c`, `Account_Name__c`,
// `My_Setting__mdt`. The `__<suffix>` shape is distinctive; scrub it defensively.
const API_NAME = /\b\w+__(?:c|mdt|e|b|x|r|share|history|feed|tag|kav|ka)\b/gi;
// Salesforce record IDs: 18-char first (so an 18-char id isn't split into a
// 15-char match + trailing 3), then 15-char.
const SF_ID_18 = /\b[a-zA-Z0-9]{18}\b/g;
const SF_ID_15 = /\b[a-zA-Z0-9]{15}\b/g;

/** Coerce any thrown value into a string message without leaking a stack. */
export function coerceErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  if (typeof error === 'string') {
    return error;
  }
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * Scrub identifying data from a free-text string and bound its length. Safe to
 * call on any string; returns `''` for nullish input. Applied to exception
 * messages AND to every exception-context property value.
 */
export function sanitizeMessage(message: string): string {
  if (!message) {
    return '';
  }
  return (
    message
      // Bound the input BEFORE the regex chain (see MAX_SANITIZE_INPUT_LENGTH) so a
      // pathological message can't trigger super-linear backtracking and hang the host.
      .slice(0, MAX_SANITIZE_INPUT_LENGTH)
      .replace(EMAIL, '[email]')
      .replace(URL, '[url]')
      .replace(HOME_PATH, '[path]')
      .replace(GENERIC_PATH, '[path]')
      .replace(METADATA_FILE, '[file]')
      .replace(API_NAME, '[name]')
      .replace(SF_ID_18, '[id]')
      .replace(SF_ID_15, '[id]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_MESSAGE_LENGTH)
  );
}

/**
 * Sanitize every value of an exception-context property bag. Keys are
 * developer-authored (low-cardinality, non-PII by construction); values are
 * scrubbed defensively in case a caller ever passes free-text.
 */
export function sanitizeProperties(properties: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(properties)) {
    sanitized[key] = sanitizeMessage(value);
  }
  return sanitized;
}

/**
 * Canonical telemetry event names (preview domain). Every property these carry
 * is non-PII by construction; the two deliberate identifiers that ride alongside
 * (the SHA-256 `projectId` and the Salesforce org IDs) are documented on the
 * telemetry provider.
 */
export const TelemetryEvent = {
  /** Extension finished activating. Measures `pluginCount`, `activationTimeMs`. */
  Activated: 'preview.activated',
  /** Once at activation: `enableFixWithVibes`. */
  SettingsSnapshot: 'settings.snapshot',
  /** User requested a preview ("Preview in Org"): `hasUri`, `hasFile`, `source`, `trigger`, `pluginId`. */
  Requested: 'preview.requested',
  /** A second preview was refused while one was running. */
  ConcurrentRefused: 'preview.concurrentRefused',
  /**
   * Terminal outcome of a run: `status`, `source`, `trigger`, `pluginId`, `isRetry`, `sourceOrgId`/`orgId` (once provisioned) (+ failure classifiers); `durationMs`.
   * The first run of the same preview that starts after a delivered Fix with Vibes hand-off (the user's or the agent's previewOrg tool) also carries `afterFixWithVibes`.
   */
  Completed: 'preview.completed',
  /** "Try Again" clicked: `pluginId`. */
  RetryInvoked: 'preview.retryInvoked',
  /**
   * One hand-off of a deploy failure to Agentforce Vibes. Enums, booleans and a published version only,
   * never the prompt, the errors, a path or the conversation id: `outcome`
   * (delivered | failed), `reason`/`rejectCode`/`deferReason` (failures only), `isContinuation`,
   * `freshRetry`, `afvVersion`; measures `failureCount`, `contextLength`, `attempts`, `durationMs`.
   */
  FixWithVibesInvoked: 'preview.fixWithVibesInvoked',
  /** User closed the panel mid-run. */
  PanelClosedByUser: 'preview.panelClosedByUser',
  /** A setting was toggled: `settingKey`, `newValue`. */
  SettingsChanged: 'settings.changed',
  /**
   * A file delete tore down the reusable preview org(s), so the next preview
   * pays the full fresh-provisioning cost instead of a near-instant reuse.
   * Emitted only when at least one org was actually torn down; measures `orgCount`.
   */
  OrgInvalidated: 'preview.orgInvalidated',
  /** Unexpected throw while running a preview (exception): `errorType`, `phase` + sanitized message. */
  PipelineError: 'preview.pipelineError'
} as const;

export type TelemetryEventName = (typeof TelemetryEvent)[keyof typeof TelemetryEvent];
