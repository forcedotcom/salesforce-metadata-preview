/**
 * Typed error hierarchy for the preview-org create/poll/reuse pipeline.
 *
 * Kept separate from {@link ./salesforceError} so the existing
 * `SalesforceError` / `isSalesforceError` surface stays untouched. These errors
 * carry a stable machine-readable `code`, a `retryable` flag (the single source
 * of truth the retry layer keys off), and optional server-side `errorCode` /
 * `fields` for diagnostics. They are re-exported from `sdk/index.ts` and the
 * package's `src/index.ts`.
 *
 * Retry contract: only `PreviewOrgTemporarilyUnavailableError` is retryable.
 * The retry layer MUST gate off `retryable` (via `isRetryablePreviewOrgError`),
 * never off message strings — the server's wording is expected to drift.
 */
export abstract class PreviewOrgError extends Error {
  /** Stable machine-readable classification code (never localized). */
  abstract readonly code: string;
  /** Whether the orchestrator should retry the whole create+poll cycle. */
  abstract readonly retryable: boolean;
  /** Server-provided errorCode when known (e.g. 'TEMPORARILY_UNAVAILABLE'). */
  readonly errorCode?: string;
  /** Server-provided offending field names when known. */
  readonly fields?: string[];

  constructor(message: string, opts?: { errorCode?: string; fields?: string[]; cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    this.errorCode = opts?.errorCode;
    this.fields = opts?.fields;
    if (opts?.cause instanceof Error) {
      // Set `cause` as a property; the ES2022 `Error` constructor option isn't
      // available under the package's es2020 target.
      (this as Error & { cause?: unknown }).cause = opts.cause;
    }
  }
}

/**
 * `create()` was rejected outright (an eligibility/precondition failure). Never
 * retryable — a fresh create with the same identity would fail identically.
 */
export class PreviewOrgIneligibleError extends PreviewOrgError {
  readonly code = 'PREVIEW_ORG_INELIGIBLE';
  readonly retryable = false;
}

/**
 * Polling reported `Status='FAILED'` with `ErrorCode='TEMPORARILY_UNAVAILABLE'`
 * (or the reuse fetch hit the same). Retryable — submitting a fresh create
 * after a short wait may succeed.
 */
export class PreviewOrgTemporarilyUnavailableError extends PreviewOrgError {
  readonly code = 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE';
  readonly retryable = true;
}

/**
 * Polling reported a non-recoverable failure (any `FAILED` without
 * `TEMPORARILY_UNAVAILABLE`, or `EXPIRED` during creation). Not retryable.
 */
export class PreviewOrgCreationFailedError extends PreviewOrgError {
  readonly code = 'PREVIEW_ORG_CREATION_FAILED';
  readonly retryable = false;
}

/**
 * During reuse, the refresh-on-fetch read of the `PreviewOrgInfo` record showed
 * the org is gone (Status `EXPIRED`, HTTP 404, or a null token). The caller
 * deletes the stale local record and creates a fresh org. Not retryable in the
 * step-retry sense — the recreate path handles it inline.
 */
export class PreviewOrgExpiredError extends PreviewOrgError {
  readonly code = 'PREVIEW_ORG_EXPIRED';
  readonly retryable = false;
}

/** Type guard for the preview-org error hierarchy. */
export const isPreviewOrgError = (e: unknown): e is PreviewOrgError => e instanceof PreviewOrgError;

/** True only when `e` is a preview-org error flagged retryable. */
export const isRetryablePreviewOrgError = (e: unknown): boolean => isPreviewOrgError(e) && e.retryable;

/**
 * Server `ErrorCode` value that marks a `FAILED` poll as transiently
 * recoverable. Retry keys off this code, never off message wording.
 */
export const PREVIEW_TEMPORARILY_UNAVAILABLE_CODE = 'TEMPORARILY_UNAVAILABLE';

/** Canonical user-facing message for the temporarily-unavailable case. */
export const PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE =
  'Preview functionality is temporarily unavailable. Please wait a few minutes and try again.';

/**
 * The server's four sandbox-eligibility rejection messages, verbatim as of Core
 * 264 (`PreviewOrgInfoObject.validateEnvironment`). An illustrative sample, not
 * the exhaustive rejection set — the server also raises precondition/validation
 * errors (invalid org/user id, org/user mismatch). NOT used for branching: the
 * server message is surfaced verbatim and its exact wording is expected to
 * drift, so nothing keys off these strings.
 */
export const PREVIEW_ELIGIBILITY_MESSAGES = [
  'Preview functionality is only available for Hyperforce sandboxes',
  'Preview functionality is only available for Dev and Dev Pro sandboxes',
  'Your sandbox org does not have the required perm for preview functionality',
  'You do not have the required permissions for preview functionality'
] as const;
