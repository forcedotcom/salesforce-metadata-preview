import { PreviewOrgRecord } from './previewStorage';

/**
 * Shared `failed` variant reused by every {@link PreviewEngine} result type
 * ({@link PreviewResult}, {@link PreviewProvisionResult},
 * {@link PreviewDeployResult}, {@link PreviewAppUrlResult}) — a pipeline step
 * or the plugin's URL resolution failed. `reason` is a human-readable string
 * for display/logging. `code` and `retryable` carry the machine-readable
 * classification when the failure came from a typed {@link PreviewOrgError}
 * (see `sdk/previewOrgErrors`), so a host can route WITHOUT parsing `reason`:
 *   - `retryable === true` → e.g. HTTP 503 + Retry-After (temporarily unavailable)
 *   - `code === 'PREVIEW_ORG_INELIGIBLE'` → e.g. HTTP 403/422 (won't succeed on retry)
 * `code`/`retryable` are absent for non-typed failures (a generic step
 * failure or a non-PreviewOrgError throw); treat that as a generic 5xx.
 * `errorCode` is the raw server code (e.g. `'TEMPORARILY_UNAVAILABLE'`) when known.
 * `detail` is an optional diagnostic detail chain, ONE entry per line. For a
 * typed {@link PreviewOrgError} it is the error's `cause` (its `stack`, falling
 * back to its `message`) as a single entry; for a deploy-stage failure it is
 * the formatted component-failure summary — one entry per failing component,
 * each `"FullName (Type) - <message>"`. This is the same per-component shape a
 * publish surfaces, so a "send to agent" flow can consume both paths
 * identically; a consumer wanting ONLY the deploy component errors gates on
 * `fixable === true` (which marks exactly that case). Absent for generic errors
 * and typed errors with no cause. Hosts render it in an optional collapsible
 * section (joining the entries for display); it is diagnostic detail, never a
 * raw top-level JS stack, never `"[object Object]"`.
 * `fixable`, when `true`, marks the failure as a user-code error an agent can
 * repair by editing source (deploy component failures) — as opposed to a
 * preview-org lifecycle failure (expiry, ineligibility, transient
 * unavailability) or infrastructure failure, which leave it undefined. A host
 * may use it to offer an agent-remediation affordance; it is gated on this
 * flag, NOT on `detail` presence (lifecycle failures also carry `detail`).
 */
export type PreviewFailure = {
  status: 'failed';
  reason: string;
  code?: string;
  retryable?: boolean;
  errorCode?: string;
  detail?: string[];
  fixable?: boolean;
};

/**
 * Discriminated result of {@link PreviewEngine.preview}. The shape lets hosts
 * route programmatically without leaning on `undefined` to disambiguate
 * "no plugin handles this file" from "pipeline failed". User-facing error
 * messages are still surfaced via {@link IUIService} — this type is purely
 * for programmatic routing (HTTP status codes, telemetry buckets, etc.).
 *
 *  - `ok` — pipeline succeeded; `frontdoorUrl` is ready to open. `orgId` is the
 *    live preview org's id, and `deployed` is `true` when THIS run performed a
 *    metadata deploy (fresh org, or a dirty org whose metadata changed) versus
 *    reusing an already-deployed org. A host pairs the two to detect stale seed
 *    data: seed data belongs to a specific `orgId`, so a redeploy (`deployed`)
 *    into the org that holds it (`orgId` matches a prior seed) means the shape
 *    the data was generated against may have changed — see the metadata-preview
 *    extension's success-panel staleness warning.
 *  - `no-plugin` — no registered plugin matches the file path.
 *  - `failed` — see {@link PreviewFailure}.
 */
export type PreviewResult =
  { status: 'ok'; frontdoorUrl: string; orgId: string; deployed: boolean } | { status: 'no-plugin' } | PreviewFailure;

/**
 * Result of {@link PreviewEngine.provision} — get-or-create a preview org for
 * the project WITHOUT deploying. `ok` carries the persisted record (identity +
 * lifecycle flags) so a host can rendezvous on it (both a UI and an agent
 * caller keyed by the same project converge on one org). No connection or token
 * is surfaced — those stay inside the engine.
 */
export type PreviewProvisionResult = { status: 'ok'; record: PreviewOrgRecord } | PreviewFailure;

/**
 * Result of {@link PreviewEngine.deploy} — provision/reuse the org then deploy
 * the project's metadata (and assign permsets when the file's plugin opts in),
 * WITHOUT minting a launch URL. `ok` has no URL by design: resolving/​minting a
 * launch URL is {@link PreviewEngine.resolveAppUrl}'s job, so a host can deploy
 * and resolve independently (e.g. run a front-end build between provision and
 * deploy). `no-plugin` mirrors `preview()` when no plugin handles the file.
 */
export type PreviewDeployResult = { status: 'ok' } | { status: 'no-plugin' } | PreviewFailure;

/**
 * Result of {@link PreviewEngine.resolveAppUrl} — resolve the deployed app's
 * launch URL(s) for an existing preview org at read time, WITHOUT deploying.
 *
 *  - `appUrl` — the STABLE, reusable launch URL resolved live from the org
 *    (a UIBundle `AppMenuItem.StartUrl` or a tab-based
 *    `/lightning/app/<DurableId>`), independent of any deploy-time session.
 *  - `frontdoorUrl` — optional, freshly minted auto-authenticating link into
 *    `appUrl`; omitted when the preview-org token can't be upgraded to a session.
 */
export type PreviewAppUrlResult =
  { status: 'ok'; appUrl: string; frontdoorUrl?: string } | { status: 'no-plugin' } | PreviewFailure;
