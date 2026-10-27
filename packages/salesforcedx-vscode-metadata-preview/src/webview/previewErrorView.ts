import { PreviewResult } from '@salesforce/metadata-preview-core';

/**
 * Where a "Fix with Vibes" hand-off stands, as the button shows it. `unavailable`
 * is a visible but disabled button (Agentforce Vibes is installed but too old);
 * the host pairs it with a `notice` saying what to do.
 */
export type FixWithVibesState = 'idle' | 'sending' | 'handedOff' | 'unavailable';

/**
 * The view model the error panel renders. This is pure presentation data: a
 * friendly `title` mapped from the failure `code`, the verbatim server `message`
 * (the engine's `reason`), a `showRetry` flag driven off `retryable`, the
 * optional diagnostic `detail` chain (shown in a collapsible section only when
 * present), and a `showFixWithVibes` flag driven off `fixable` (gates the "Fix
 * with Vibes" agent-remediation button).
 *
 * `fixState` and `notice` are filled in by the host after a hand-off starts: the
 * button's state and a one-line status under the buttons.
 */
export interface ErrorView {
  title: string;
  message: string;
  showRetry: boolean;
  detail?: string;
  showFixWithVibes?: boolean;
  fixState?: FixWithVibesState;
  notice?: string;
}

/**
 * Friendly, product-copy titles keyed on the typed failure `code`. These are the
 * Figma wording (a host-presentation concern — a server host would render
 * different chrome), which is why the mapper lives in the host, not core. A
 * failure with no `code` (a generic/non-PreviewOrg failure) or an unrecognized
 * `code` falls back to {@link FALLBACK_TITLE}.
 */
const TITLE_BY_CODE: Readonly<Record<string, string>> = {
  PREVIEW_ORG_TEMPORARILY_UNAVAILABLE: 'Server Time-out! Failed to load Preview Org.',
  PREVIEW_ORG_INELIGIBLE: 'Preview Org unavailable for this sandbox.',
  PREVIEW_ORG_CREATION_FAILED: 'Failed to create your Preview Org.',
  PREVIEW_ORG_EXPIRED: 'Your Preview Org is no longer available.'
};

/** Generic title for failures with no/unknown `code`. */
const FALLBACK_TITLE = 'Failed to load Preview.';

/**
 * Map a failed {@link PreviewResult} into the {@link ErrorView} the panel renders.
 *
 *  - `title` comes from {@link TITLE_BY_CODE} keyed on `code`, else the fallback.
 *  - `message` is the verbatim server `reason` (never re-worded — a host must not
 *    reinterpret the engine's failure text).
 *  - `showRetry` is keyed strictly off the `retryable` flag (never message
 *    strings — the server's wording is expected to drift).
 *  - `detail` is the engine's per-line diagnostic chain (`string[]`), joined into
 *    a single newline-delimited string for display; the panel omits the
 *    collapsible stack-trace section when it is empty/undefined.
 *  - `showFixWithVibes` is keyed off the `fixable` flag AND the host's
 *    `fixWithVibesEnabled` feature flag — NOT off `detail` presence. Preview-org
 *    lifecycle failures (expiry, ineligibility) also carry `detail` (from their
 *    typed error's cause) but are not user-code errors an agent can repair, so
 *    they leave `fixable` unset and the button stays hidden. Only deploy
 *    component failures set `fixable === true`. `fixWithVibesEnabled` gates the
 *    whole affordance behind a VS Code setting (default off): when it is `false`
 *    the button never shows even for a fixable failure.
 *
 * @param fixWithVibesEnabled whether the "Fix with Vibes" feature flag is on
 *   (from the `salesforce.metadataPreview.enableFixWithVibes` setting). Required
 *   with no default so every call site makes the choice explicitly (a forgotten
 *   flag is a compile error, not a silently hidden button); passing `false` keeps
 *   the button hidden even for a fixable failure.
 */
export const mapErrorView = (
  result: Extract<PreviewResult, { status: 'failed' }>,
  fixWithVibesEnabled: boolean
): ErrorView => ({
  title: (result.code && TITLE_BY_CODE[result.code]) || FALLBACK_TITLE,
  message: result.reason,
  showRetry: result.retryable === true,
  detail: result.detail?.length ? result.detail.join('\n') : undefined,
  showFixWithVibes: result.fixable === true && fixWithVibesEnabled
});
