/**
 * Timeout for polling preview-org creation to completion, INCLUDING best-effort
 * access-token population after Status==='CREATED' (a per-minute upstream cron mints
 * the token once CName propagation completes). Provisional 5 min; tune to upstream
 * p95/p99 once prod0 data is available (spec D4). Governs BOTH the inner PollingClient
 * timeout (createOrg.ts) and is the basis for the outer per-step timeout
 * (getOrCreateOrgStep), ensuring inner <= outer so the orchestrator does not abort a
 * still-legitimate poll.
 */
export const PREVIEW_ORG_POLL_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Poll cadence for the create-org PollingClient. Intentionally far coarser than the
 * per-minute upstream token cron — still detects token arrival within one cron cycle —
 * to bound source-org Tooling-API load over the multi-minute ceiling. Tune alongside
 * the timeout per spec D4.
 */
export const PREVIEW_ORG_POLL_FREQUENCY_MS = 10 * 1000;
