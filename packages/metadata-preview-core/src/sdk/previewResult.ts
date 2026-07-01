/**
 * Discriminated result of {@link PreviewEngine.preview}. The shape lets hosts
 * route programmatically without leaning on `undefined` to disambiguate
 * "no plugin handles this file" from "pipeline failed". User-facing error
 * messages are still surfaced via {@link IUIService} — this type is purely
 * for programmatic routing (HTTP status codes, telemetry buckets, etc.).
 *
 *  - `ok` — pipeline succeeded; `frontdoorUrl` is ready to open.
 *  - `no-plugin` — no registered plugin matches the file path.
 *  - `failed` — a pipeline step or the plugin's URL resolution failed.
 *    `reason` is a human-readable string for display/logging. `code` and
 *    `retryable` carry the machine-readable classification when the failure
 *    came from a typed {@link PreviewOrgError} (see `sdk/previewOrgErrors`), so
 *    a host can route WITHOUT parsing `reason`:
 *      - `retryable === true` → e.g. HTTP 503 + Retry-After (temporarily unavailable)
 *      - `code === 'PREVIEW_ORG_INELIGIBLE'` → e.g. HTTP 403/422 (won't succeed on retry)
 *    `code`/`retryable` are absent for non-typed failures (a generic step
 *    failure or a non-PreviewOrgError throw); treat that as a generic 5xx.
 *    `errorCode` is the raw server code (e.g. `'TEMPORARILY_UNAVAILABLE'`) when known.
 *    `detail` is an optional diagnostic detail chain lifted from a typed error's
 *    `cause` (its `stack`, falling back to its `message`) — present ONLY when the
 *    typed {@link PreviewOrgError} carried a `cause`; absent otherwise (generic
 *    errors and typed errors with no cause). Hosts render it in an optional
 *    collapsible section; it is diagnostic detail, never a raw top-level JS stack.
 */
export type PreviewResult =
  | { status: 'ok'; frontdoorUrl: string }
  | { status: 'no-plugin' }
  | { status: 'failed'; reason: string; code?: string; retryable?: boolean; errorCode?: string; detail?: string };
