import type { PreviewFailure } from '@salesforce/metadata-preview-core';

/** Most failing components described to the agent; the rest are summarized as a count. */
const MAX_FAILURES = 50;
/** Max chars kept per interpolated field (a detail line, a path). */
const MAX_FIELD_LENGTH = 1_000;
/** Max chars of the whole context block. AFV enforces no cap of its own. */
const MAX_CONTEXT_LENGTH = 20_000;
/** Headroom kept for the trailing "N more errors omitted" line. */
const OMITTED_NOTE_RESERVE = 80;

/**
 * The visible prompt. It is a constant on purpose: it is echoed verbatim as the
 * user's chat bubble, so it is written in the user's voice, names where the request
 * came from (Metadata Preview) and carries the instructions the agent must follow.
 * It never mentions the silent context: the user cannot see it, and AFV already
 * introduces it to the model. The specifics (the errors, the previewed file) travel
 * in that context, which AFV fences as untrusted DATA and so cannot be relied on to
 * carry instructions.
 *
 * It closes the loop through AFV's `previewOrg` tool. AFV's own tool guidance asks
 * for a dry-run before the first call; the preview org already exists here (a
 * failed deploy keeps it), so the prompt waives that. The last sentence covers the
 * tool being unavailable (it is off by default in AFV) or blocked on this turn, so
 * the agent stops cleanly and the user previews again themselves.
 */
export const FIX_PROMPT =
  "Metadata Preview couldn't deploy my project to its preview org. " +
  'Fix the errors, then run previewOrg again (skip the dry run). ' +
  "If you can't run it, tell me when the fixes are done.";

/** What gets handed to Agentforce Vibes for one fix attempt. */
export interface FixRequest {
  /** Visible in the chat bubble. */
  prompt: string;
  /** Silent, facts-only description of the failure. */
  context: string;
  /** How many failing components the context describes (after capping). */
  failureCount: number;
  /** True when the failure list or the context was cut to fit a cap. */
  truncated: boolean;
}

export interface BuildFixRequestOptions {
  /** Map the previewed file's path to the form shown to the agent (workspace-relative). */
  toDisplayPath: (path: string) => string;
  /** The file the failed preview was for; undefined for an org home page preview. */
  previewedFile?: string;
}

/**
 * Neutralize one untrusted field before it enters the context. The order matters:
 * - NFKC first, so look-alikes (fullwidth `＜` and `＞`, fullwidth letters) become the
 *   plain characters the later steps act on.
 * - Control characters and line or paragraph separators (including U+0085, U+2028 and
 *   U+2029) become a space, so a field cannot forge a new entry. Invisible format
 *   characters (zero-width, bidi overrides, Unicode tags) are dropped: the model reads
 *   them, a person looking at the error panel does not.
 * - Backticks become quotes.
 * - The fence token `external_context` is renamed AFTER the invisible characters are
 *   gone, so it cannot be rebuilt by splitting it, and so an escaped `&lt;/external_context&gt;`
 *   does not read as AFV's closing tag.
 * - Angle brackets become entities. AFV replaces raw `<` and `>` with spaces to protect
 *   its fence, which would silently mangle a message such as "Entity <Foo> not found";
 *   entities keep it readable while remaining inert.
 * The result is length-capped.
 */
const sanitizeField = (value: string): string => {
  const cleaned = value
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/`/g, "'")
    .replace(/external_context/gi, 'external-context')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
  return cleaned.length > MAX_FIELD_LENGTH ? `${cleaned.slice(0, MAX_FIELD_LENGTH)}...` : cleaned;
};

/**
 * Build the Agentforce Vibes request for a failed deploy. Pure: no VS Code, no
 * I/O, so every cap and escape is unit-testable.
 *
 * The errors come from the failure's `detail`: one line per failing component,
 * formatted `FullName (Type) - problem (line:col)`, in the Metadata API's order
 * (the first is usually the root cause). A failure without any still yields a
 * request: the agent is told the deploy failed and can read the preview output
 * itself.
 */
export const buildFixRequest = (failure: PreviewFailure, options: BuildFixRequestOptions): FixRequest => {
  const entries = (failure.detail ?? [])
    .map(sanitizeField)
    .filter(line => line !== '')
    .map((line, i) => `${i + 1}. ${line}`);

  const total = entries.length;
  const header = [
    'Origin: the Fix with Vibes button in the Salesforce Metadata Preview extension.',
    total > 0
      ? `The last deployment to the preview org failed with ${total} component error${total === 1 ? '' : 's'}. ` +
        'Each entry reads: component name (type) - problem, with (line:column) when known. ' +
        'Find the source file from the component name and type. ' +
        'The first entry is the root cause; later entries can be cascading effects that disappear once it is fixed.'
      : 'The last deployment to the preview org failed and no component details were available.',
    'The whole project is deployed, so a failing component can be anywhere in it, not only the previewed file.',
    'File paths are relative to the workspace root.',
    options.previewedFile
      ? `Previewed file (the file_path for previewOrg): ${sanitizeField(options.toDisplayPath(options.previewedFile))}`
      : 'Previewed: the org home page (call previewOrg with no file_path).'
  ].join('\n');

  const kept: string[] = [];
  let length = header.length;
  for (const entry of entries.slice(0, MAX_FAILURES)) {
    // +2 for the blank line that separates entries.
    if (length + entry.length + 2 > MAX_CONTEXT_LENGTH - OMITTED_NOTE_RESERVE) {
      break;
    }
    kept.push(entry);
    length += entry.length + 2;
  }
  const omitted = total - kept.length;

  const context = [
    header,
    ...kept,
    ...(omitted > 0 ? [`${omitted} more error${omitted === 1 ? '' : 's'} omitted.`] : [])
  ].join('\n\n');

  return { prompt: FIX_PROMPT, context, failureCount: kept.length, truncated: omitted > 0 };
};
