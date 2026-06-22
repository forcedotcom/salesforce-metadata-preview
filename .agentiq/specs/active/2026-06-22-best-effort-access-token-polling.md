# Preview Org Best-Effort Access Token: Integration Polling

**Status:** active
**Epic:** a3QEE000002OAQ52AO (Preview in an org Experience on Agentforce Vibes)
**Date:** 2026-06-22
**Source:** Slack thread (C095G45FUV7 / 1781293261.915649) with the upstream preview-org service team

## Context

The upstream preview-org service changed token generation to **best-effort**: preview-org
creation now succeeds even if the access token is not yet available. After org creation,
CName propagation can lag, during which API calls to mint the token fail. A per-minute cron
job populates the token once CNames propagate. Our integration must therefore wait for a
non-null access token when polling for preview-org completion, rather than treating
`Status === 'CREATED'` as done on its own. Upstream change is in 264, backported to 262.

## Goals

- Make preview-org creation resilient to the upstream best-effort access-token change so that a CREATED org with a not-yet-populated token no longer causes a spurious failure or discarded org.
- Treat the access token as a first-class completion gate in the create-poll flow, mirroring the reuse path which already requires Status===CREATED AND a non-null token.
- Provide a deterministic, actionable outcome when the token does not populate within the polling budget, rather than a silent recreate or a misleading missing-auth error.

## Requirements

- R1: The create-poll loop in createOrg.ts MUST treat creation as complete only when Status===CREATED AND AccessToken is non-null (and non-empty); when CREATED but AccessToken null/empty, polling MUST continue rather than completing.
- R2: The post-poll hard validation that currently throws when AccessToken is null MUST no longer be reachable for a still-populating token, because polling only completes once the token is present; the only no-token exit is the timeout/terminal path (R5).
- R3: FAILED (incl. TEMPORARILY_UNAVAILABLE) and EXPIRED handling in the poll loop MUST remain unchanged in behavior and error typing; the token-presence gate applies only to the CREATED branch.
- R4: When Status===CREATED and AccessToken is non-null on any poll, the flow MUST complete immediately without waiting additional poll cycles, preserving existing fast-path latency.
- R5: If the polling deadline is reached while CREATED but token still null, the flow MUST surface a single typed error distinguishable from a creation FAILED error and MUST NOT silently discard the org and loop into an immediate recreate within the same attempt.
- R6: The create-poll timeout value MUST be configurable (constant or injected config) rather than hard-coded inline, so it can be tuned once prod0 CName data is available without changing poll logic.
- R7: If the create-poll timeout is increased beyond 3 minutes, the per-step timeout and retry budget in getOrCreateOrgStep.ts MUST be adjusted so the step does not abort or fire its 60s retry while a single create+poll is still legitimately waiting for token population.

## Decisions

- D1: Enforce the non-null-token wait inside the PollingClient completion condition: complete only when Status==='CREATED' && AccessToken && Username && LoginUrl, else return {completed:false} — *Rationale: Single lowest-blast-radius site; reuses PollingClient retry/cadence; FAILED/EXPIRED branches still fire first; gating on all three fields matches post-poll invariant (createOrg.ts:154) and reuse invariant (orgManager.ts:345).*
- D2: Keep the post-poll auth-field check (createOrg.ts:154-156) as a defensive assert even though D1 makes it unreachable on the happy path — *Rationale: Guards the unknown->record cast against future predicate weakening; zero runtime cost; existing test stays green.*
- D3: Co-locate the inner poll timeout and outer per-step timeout behind one shared constant (PREVIEW_ORG_POLL_TIMEOUT_MS); do not split them — *Rationale: Both budgets are 3min by coincidence; raising poll timeout alone is inert because the outer step Promise.race (baseSetupStep.ts:133-135) fires first and throws a generic non-retryable Error. One constant makes inner<=outer explicit and tunable in one edit.*
- D4: Set the timeout budget conservatively now (provisional 5 min, config-overridable) and widen when upstream provides p95/p99; leave step retry count unchanged — *Rationale: Cron runs every 60s on top of variable CName propagation, so 3min has little margin; tune the single-wait timeout not retry count because retrying mints a new PreviewOrgInfo record and abandons the one whose cron is already counting down.*
- D5: Classify token-never-arrives as the non-retryable terminal state: PollingClient throws SfError('PollingClientTimeout') which is not a PreviewOrgError, so isRetryablePreviewOrgError returns false and the step does not retry; optionally set a preview-specific timeout error name for telemetry — *Rationale: A timeout after a generous budget signals genuine upstream breakage, not a transient blip; recreating restarts the same variable wait against a fresh record and burns the second 60s backoff the step-timeout math cannot afford.*
- D6: No change to the reuse path fetchFreshCredentials (orgManager.ts:304-360) — *Rationale: It already gates Status==='CREATED' && accessToken and throws PreviewOrgExpiredError when no live token; a transient null correctly routes to delete-and-recreate which then goes through the new create-time wait.*
- D7: No backward-compatibility branching or feature flag for pre-264 instances — *Rationale: New predicate is a strict superset of old: when token already present at CREATED (historical norm) it completes on first poll exactly as today; only new behavior is waiting when token null, a state old code would have crashed on at createOrg.ts:154. Makes the 262 backport identical to 264.*
- D8: Emit a dedicated debug log line on each poll iteration when CREATED-but-token-null (logging a hasToken boolean, never the token value), distinct from the generic status line — *Rationale: Distinguishes the new token-wait phase from a genuine IN_PROGRESS stall in field diagnosis and yields data to tune the D4 timeout; logging hasToken not the token preserves the never-persist-token invariant.*

## Acceptance Criteria

- GIVEN a PreviewOrgInfo record returning CREATED with AccessToken null WHEN the poll callback evaluates it THEN it returns completed:false and polling continues. (R1)
- GIVEN a record returning CREATED+null on first poll and non-null token on a later poll WHEN polling runs THEN create resolves using the later token, only after token became non-null. (R1, R4)
- GIVEN a record returning CREATED with non-null token on first poll WHEN polling runs THEN create resolves on that first poll with no additional poll-interval wait. (R4)
- GIVEN a record returning FAILED+TEMPORARILY_UNAVAILABLE (and separately EXPIRED) WHEN polling runs THEN the same typed errors are thrown as before the change. (R3)
- GIVEN a record staying at CREATED+null past the configured timeout WHEN the deadline elapses THEN a single typed timeout/unavailable error is thrown and no discard-and-recreate occurs in that same attempt. (R5)
- GIVEN the timeout is sourced from a configurable value WHEN the value is changed THEN the poll loop uses the new value with no edit to the poll callback logic. (R6)
- GIVEN the create-poll timeout is set at/under the per-step timeout WHEN a single create+poll runs to that timeout THEN the orchestrator step does not abort nor trigger its retry before create-poll completes or times out on its own. (R7)

## Open Questions (must be empty before Gate 1)

- Q1: What is the expected/observed max token-population delay after CREATED? Sets the concrete poll timeout (R6). Until upstream prod0 data exists, what interim timeout to ship? → Ship a provisional 5-minute create-poll timeout, sourced from the configurable PREVIEW_ORG_POLL_TIMEOUT_MS constant (D4), not hard-coded inline. The per-minute token cron sits on top of variable CName propagation, so today's 3 min leaves little margin; 5 min is conservative-but-bounded. Treat as provisional and tune to upstream p95/p99 once prod0 data is available — because the value is config-overridable (R6/AC6), tuning later requires only changing the constant.
- Q2: On timeout with still-null token (R5): fail with 'try again' and stop, OR re-poll the SAME existing org/record (cron will populate) rather than recreate? → Fail with a single typed, non-retryable timeout/unavailable error and stop — do NOT discard-and-recreate within the same attempt (D5). PollingClient throws SfError('PollingClientTimeout'), which is not a PreviewOrgError, so the step does not retry. Genuinely-stale orgs are handled separately on a later invocation by the reuse path's fetchFreshCredentials delete-and-recreate (D6), which then flows through this same create-time token-wait.
- Q3: Must we support pre-264/pre-backport instances with old fail-on-token behavior, or assume all targeted instances (262/264+) have best-effort+cron by ship time? → No version gating, feature flag, or backward-compat branching (D7). The new completion predicate is a strict superset: when a token is already present at CREATED (historical/pre-264 norm) it completes on the first poll exactly as today; the only new behavior is continuing to poll when the token is null at CREATED. This makes the 262 backport identical to the 264 change.

## Change Log

- 2026-06-22: Initial draft from planning team (PM + Architect + Scrum Master)
- 2026-06-22: Gate 1 approved. Per reviewer feedback on the release-plan doc, the two
  originally-sequential stories (completion-gate, then shared-timeout-constant) were merged
  into a single story with a single commit — both halves edit the same createOrg.ts
  poll-options block and were never parallel-safe, so the split added coordination overhead
  with no parallelism benefit (D9). Activated; created GUS story W-23120925 (5 pts, R1–R7).
