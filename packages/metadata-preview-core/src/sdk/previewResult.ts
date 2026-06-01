/**
 * Discriminated result of {@link PreviewEngine.preview}. The shape lets hosts
 * route programmatically without leaning on `undefined` to disambiguate
 * "no plugin handles this file" from "pipeline failed". User-facing error
 * messages are still surfaced via {@link IUIService} — this type is purely
 * for programmatic routing (HTTP status codes, telemetry buckets, etc.).
 *
 *  - `ok` — pipeline succeeded; `frontdoorUrl` is ready to open.
 *  - `no-plugin` — no registered plugin matches the file path.
 *  - `failed` — a pipeline step or the plugin's URL resolution threw, or
 *    org-setup returned `undefined`. `reason` is a short machine-friendly
 *    string (`'org-setup-failed'`, an `Error.message`, or stringified
 *    non-Error throw).
 */
export type PreviewResult =
  | { status: 'ok'; frontdoorUrl: string }
  | { status: 'no-plugin' }
  | { status: 'failed'; reason: string };
