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
 *    `detail` is an optional diagnostic detail chain. For a typed
 *    {@link PreviewOrgError} it is lifted from the error's `cause` (its `stack`,
 *    falling back to its `message`); for a deploy-stage failure it is the
 *    formatted component-failure summary. Absent for generic errors and typed
 *    errors with no cause. Hosts render it in an optional collapsible section;
 *    it is diagnostic detail, never a raw top-level JS stack, never `"[object Object]"`.
 *    `fixable`, when `true`, marks the failure as a user-code error an agent can
 *    repair by editing source (deploy component failures) — as opposed to a
 *    preview-org lifecycle failure (expiry, ineligibility, transient
 *    unavailability) or infrastructure failure, which leave it undefined. A host
 *    may use it to offer an agent-remediation affordance; it is gated on this
 *    flag, NOT on `detail` presence (lifecycle failures also carry `detail`).
 */
export type PreviewResult =
  | { status: 'ok'; frontdoorUrl: string }
  | { status: 'no-plugin' }
  | {
     
      status: 'failed';
     
      reason: string;
     
      code?: string;
     
      retryable?: boolean;
     
      errorCode?: string;
      detail?: string;
      fixable?: boolean;
      /**
       * Human-readable component-level deploy failures, each formatted as
       * `"FullName (Type): <message>"`. Present when the failure came from a
       * metadata deploy step; lets a host surface preview deploy failures with
       * the same `componentErrors[]` shape as a publish (so a "send to agent"
       * flow can consume both paths identically).
       */
      componentErrors?: string[];
    };
