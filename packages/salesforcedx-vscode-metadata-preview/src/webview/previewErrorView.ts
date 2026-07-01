import { PreviewResult } from '@salesforce/metadata-preview-core';

/**
 * The view model the error panel renders. This is pure presentation data — a
 * friendly `title` mapped from the failure `code`, the verbatim server `message`
 * (the engine's `reason`), a `showRetry` flag driven off `retryable`, and the
 * optional diagnostic `detail` chain (shown in a collapsible section only when
 * present).
 */
export interface ErrorView {
  title: string;
  message: string;
  showRetry: boolean;
  detail?: string;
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
 *  - `detail` is passed through untouched; the panel omits the collapsible
 *    stack-trace section when it is undefined.
 */
export const mapErrorView = (result: Extract<PreviewResult, { status: 'failed' }>): ErrorView => ({
  title: (result.code && TITLE_BY_CODE[result.code]) || FALLBACK_TITLE,
  message: result.reason,
  showRetry: result.retryable === true,
  detail: result.detail
});
