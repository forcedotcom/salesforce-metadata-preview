/**
 * How long to poll for preview-org creation, including the wait for the access
 * token to populate: an org can reach Status==='CREATED' before its token exists,
 * and a per-minute upstream cron mints it once CName propagation completes. This
 * is also the basis for the orchestrator's per-step timeout, which is kept larger
 * so the step does not abort a poll that is still legitimately waiting.
 */
export const PREVIEW_ORG_POLL_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Poll cadence. Deliberately coarser than the per-minute token cron — still picks
 * up the token within one cron cycle — to keep source-org Tooling-API load low
 * over the multi-minute timeout.
 */
export const PREVIEW_ORG_POLL_FREQUENCY_MS = 10 * 1000;
