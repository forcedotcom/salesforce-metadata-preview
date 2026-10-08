# KQL Query Library

A curated set of eleven ready-to-run KQL queries for the Metadata Preview extension. Each one targets a different preview event slice and a different KQL technique, so use them as starting points and adjust the time window, the `by` dimension, or the chart type to fit the real question.

Every query already applies the two required filters:
`extensionName == 'salesforcedx-vscode-metadata-preview'` and a `commandName` match. Scope on the `extensionName` custom dimension, NOT `common.extname`: Salesforce Core collapses `common.extname` to the pack name `salesforcedx-vscode` for this extension, so a `common.extname == 'salesforcedx-vscode-metadata-preview'` filter matches ZERO rows. See [../SKILL.md](../SKILL.md) for the schema, the full scoping note, and the four query rules; see [event-catalog.md](event-catalog.md) for every event's full property and measurement list. Most events' emit sites live in [extension.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts); the two CORE events (`preview.setupStep`, `preview.deployScale`) are emitted from [previewOrchestrator.ts](../../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts) but land in the same `customEvents` table.

Reminder on the four rules these queries follow: scope by `extensionName` (not `common.extname`), match the event by `commandName` (not the top-level `name`), read custom fields with bracket notation only (`customDimensions['status']`), and cast before use (`tostring(...)` for strings, `toint`/`todouble(...)` for numeric measurements read from `customMeasurements`).

---

## 1. Preview Success Rate (the headline health number)

Event: `preview.completed` (the primary event), property `status` (`ok` vs. `no-plugin` vs. `failed`). Technique: a single `summarize` with `count()` plus `countif(status == "ok")`, then a computed percentage. No chart, just the ratio.

```kql
// What fraction of preview runs end in a working preview?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.completed"
| where timestamp > ago(30d)
| extend status = tostring(customDimensions['status'])
| summarize Total = count(), Ok = countif(status == "ok")
| extend SuccessRatePct = round(100.0 * Ok / Total, 1)
| project Total, Ok, SuccessRatePct
```

To watch the trend over time instead of a single number, add `bin(timestamp, 1d)` to the `summarize by` and render a `timechart` of `SuccessRatePct`.

---

## 2. Most-Previewed Metadata Types (the pluginId dimension)

Event: `preview.requested`, property `pluginId`. Technique: group a low-cardinality string dimension into a ranked barchart. `pluginId` is the fixed catalog ID (never anything derived from the filename or path), so the values are exactly the plugin catalog: `salesforce.apexclass`, `salesforce.customApplication`, `salesforce.permissionset`, `salesforce.agent`, `salesforce.customobject`, `salesforce.flow`, `salesforce.flexipage`, and `salesforce.home` (the no-file fallback target).

```kql
// Which metadata types get previewed most?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.requested"
| where timestamp > ago(30d)
| extend pluginId = tostring(customDimensions['pluginId'])
| where isnotempty(pluginId)
| summarize Previews = count() by pluginId
| order by Previews desc
| render barchart with (title="Most-Previewed Metadata Types")
```

`pluginId` is omitted on `preview.requested` when the file type is unsupported, so `isnotempty(pluginId)` drops those runs. A high `salesforce.home` share means users are previewing with no file resolved (the org-home fallback). Swap the event for `preview.completed` if you want to rank by completed runs rather than invocations.

---

## 3. Failure Classification (why previews fail)

Event: `preview.completed` filtered to `status == "failed"`, property `code` (our own local failure enum). Technique: filter on one property value, then group a second property into a barchart.

```kql
// Break failed previews down by our local failure code.
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.completed"
| where timestamp > ago(30d)
| extend status = tostring(customDimensions['status'])
| where status == "failed"
| extend code = tostring(customDimensions['code'])
| summarize Failures = count() by code
| order by Failures desc
| render barchart with (title="Preview Failure Classification")
```

`code` is optional even on a failure, so a blank bucket means the failure carried no local code. For a server-side view, slice by `errorCode` instead (a Salesforce StatusCode passthrough): `extend errorCode = tostring(customDimensions['errorCode'])`. `errorCode` is gated to the `/^[A-Z0-9_]+$/` shape at the source (see [emitCompleted in extension.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)), so any non-conforming value arrives as the literal `OTHER`, never free text. The `retryable` and `fixable` booleans (the strings `"true"`/`"false"`) are available on the same failed events for a further cut.

---

## 4. Preview Latency Distribution (org reuse vs. fresh build)

Event: `preview.completed`, measurement `durationMs`. Technique: cast a `customMeasurements` value with `todouble`, then bucket it with `case()`. The buckets are tuned to preview reality: reusing an existing preview org is near-instant, while provisioning a fresh org can take 15 to 30 minutes.

```kql
// How long do preview runs take, from click to terminal outcome?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.completed"
| where timestamp > ago(30d)
| extend durationMs = todouble(customMeasurements['durationMs'])
| extend bucket = case(
    durationMs < 3000,    "1. Instant org reuse (<3s)",
    durationMs < 15000,   "2. Warm reuse + deploy (3-15s)",
    durationMs < 60000,   "3. Slow deploy (15-60s)",
    durationMs < 300000,  "4. Org provisioning (1-5m)",
    durationMs < 900000,  "5. Fresh org build (5-15m)",
    "6. Long build (>15m)")
| summarize Runs = count() by bucket
| order by bucket asc
| render barchart with (title="Preview Latency Distribution")
```

`durationMs` rides on every `preview.completed` regardless of outcome, so this mixes successful and failed runs. Add `| extend status = tostring(customDimensions['status']) | where status == "ok"` before the bucketing to measure only the latency of previews that actually opened.

---

## 5. Fix with Vibes (availability at the moment of the click)

Event: `preview.fixWithVibesInvoked`, property `available` (did the Agentforce Vibes command resolve, meaning AFV was installed AND ready). Technique: `summarize count() by` a boolean, rendered as a piechart.

```kql
// When users click "Fix with Vibes", is AFV actually available?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.fixWithVibesInvoked"
| where timestamp > ago(30d)
| extend available = tostring(customDimensions['available'])
| summarize Invocations = count() by available
| render piechart with (title="Fix with Vibes: AFV Availability at Click")
```

That measures click volume. To measure per-user adoption instead, count distinct users with `dcount(user_Id)`. `user_Id` is the standard App Insights column carrying the anonymized user identifier that the Salesforce platform telemetry layer attaches (preview's own code never sets it, and it is the only PER-USER identity dimension, used purely to count unique users in aggregate, per [docs/telemetry-overview.md](../../../../docs/telemetry-overview.md)). The `projectId` / `sourceOrgId` / `orgId` correlation dimensions (query 11) identify a workspace or an org, never a person, so they do not overlap with `user_Id`:

```kql
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.fixWithVibesInvoked"
| where timestamp > ago(30d)
| extend available = tostring(customDimensions['available'])
| summarize Users = dcount(user_Id) by available
```

The event also carries an `errorTextLength` measurement (a character COUNT of the payload handed to AFV, never the text itself); `summarize avg(todouble(customMeasurements['errorTextLength']))` gives the typical size of a fix request.

---

## 6. Requested to Completed Funnel (where runs drop off)

Cross-event: `preview.requested` (start), `preview.completed` (outcome by `status`), `preview.concurrentRefused` (a second preview refused while one was running), and `preview.panelClosedByUser` (the user closed the panel mid-run). Technique: a `let`-bound scoped table, then a single-row pivot built from `countif()` across events selected with an `in (...)` `commandName` match.

```kql
// Funnel: invocations, outcomes, and the two abandonment signals.
let scope =
    customEvents
    | where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
    | where timestamp > ago(30d);
scope
| where customDimensions['commandName'] in (
    "preview.requested",
    "preview.completed",
    "preview.concurrentRefused",
    "preview.panelClosedByUser")
| extend event  = tostring(customDimensions['commandName']),
         status = tostring(customDimensions['status'])
| summarize
    Requested         = countif(event == "preview.requested"),
    CompletedOk       = countif(event == "preview.completed" and status == "ok"),
    CompletedNoPlugin = countif(event == "preview.completed" and status == "no-plugin"),
    CompletedFailed   = countif(event == "preview.completed" and status == "failed"),
    ConcurrentRefused = countif(event == "preview.concurrentRefused"),
    ClosedByUser      = countif(event == "preview.panelClosedByUser")
```

`preview.concurrentRefused` and `preview.panelClosedByUser` carry no properties, so the occurrence count is the whole signal. For a retry-rescue view instead, count `preview.retryInvoked` against `preview.completed` where `isRetry == "true"` and `status == "ok"` (both `tostring(customDimensions[...])`) to see how often "Try Again" turns a failure into a working preview.

---

## 7. Setup Step Timing (attribute the total to each stage)

Event: `preview.setupStep` (emitted by CORE, one per executed step), property `step`, measurement `durationMs`. Technique: average and percentile a `customMeasurements` value grouped by a fixed step-name enum, so you can see whether org-create, deploy, or permset dominates a run's wall-clock. `preview.completed.durationMs` gives the total; this breaks it down.

```kql
// Where does a preview run spend its time, step by step?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.setupStep"
| where timestamp > ago(30d)
| extend step = tostring(customDimensions['step']),
         durationMs = todouble(customMeasurements['durationMs'])
| summarize Runs = count(), AvgMs = round(avg(durationMs), 0), P50 = round(percentile(durationMs, 50), 0), P95 = round(percentile(durationMs, 95), 0) by step
| order by AvgMs desc
```

`step` is one of `getOrCreateOrg`, `deployMetadata`, `assignPermissions`. The `getOrCreateOrg` step runs on every fresh preview and carries a `reused` flag (`tostring(customDimensions['reused'])`: `"true"` reused a warm org, `"false"` created a fresh one) so create-vs-reuse is read from that row, not inferred from the step's absence. A SKIPPED step emits nothing (a warm org whose metadata is already deployed skips `deployMetadata` / `assignPermissions`), and no step past a failure is emitted. To see only failed steps, add `| extend status = tostring(customDimensions['status']) | where status == "failed"`; to isolate the deploy's own start-to-end time, filter `step == "deployMetadata"`; to split org setup by create-vs-reuse, add `| extend reused = tostring(customDimensions['reused'])` and group `by step, reused`.

---

## 8. Deploy Scale Distribution (how big are the deploys)

Event: `preview.deployScale` (emitted by CORE), property `scaleBucket`. Technique: group a fixed, ordered size-bucket enum into a barchart. The bucket is a coarse component count, never the exact number, so this shows the order of magnitude of what users preview.

```kql
// What size are the metadata deploys behind previews?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.deployScale"
| where timestamp > ago(30d)
| extend scaleBucket = tostring(customDimensions['scaleBucket'])
| summarize Deploys = count() by scaleBucket
| order by scaleBucket asc
| render barchart with (title="Deploy Scale Distribution")
```

`scaleBucket` is one of `1-10`, `11-50`, `51-200`, `201-500`, `500+` (ordering `asc` on the string sorts these correctly except `500+`, which trails; reorder manually if it matters). The event fires whether the deploy succeeded or failed, so it reflects attempted scale. It is emitted only when a positive component total is available, so its count can be lower than the count of `deployMetadata` steps.

---

## 9. Fresh Org Rebuilds from File Deletes (org invalidation volume)

Event: `preview.orgInvalidated`, measurement `orgCount`. Technique: a daily timechart of occurrence count plus the total orgs torn down. Each event marks a workspace delete that invalidated the reusable preview org(s), so the next preview must rebuild from scratch, which is the expensive 15-to-30-minute path in the latency query above.

```kql
// How often do file deletes force a fresh org rebuild?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.orgInvalidated"
| where timestamp > ago(30d)
| extend orgCount = toint(customMeasurements['orgCount'])
| summarize Invalidations = count(), OrgsTornDown = sum(orgCount) by bin(timestamp, 1d)
| order by timestamp asc
| render timechart with (title="Preview Org Invalidations per Day")
```

The event only fires when at least one org was actually torn down (`orgCount >= 1`), so every row is a real rebuild trigger. A delete that invalidated nothing, or a `deleteAll` that threw, emits nothing. Correlate a spike here with a rise in the "Fresh org build" / "Long build" buckets of query 4. This event also carries `sourceOrgId` (the source org whose preview orgs were torn down), so you can scope it to one customer by adding `| where tostring(customDimensions['sourceOrgId']) == "00Dxx0000000000AAA"` (see query 11).

---

## 10. Invocation by Source and Trigger (who previews, and from where)

Event: `preview.requested`, properties `source` and `trigger`. Technique: group two fixed low-cardinality enums together into a ranked breakdown. This separates this extension's own UI usage from programmatic callers (e.g. Agentforce Vibes).

```kql
// Who starts previews, and from which surface?
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.requested"
| where timestamp > ago(30d)
| extend source = tostring(customDimensions['source']),
         trigger = tostring(customDimensions['trigger'])
| summarize Invocations = count() by source, trigger
| order by Invocations desc
```

`source` is one of `vscode-ui`, `agentforce-vibes`, `unknown`; `trigger` is one of `editor-button`, `command-palette`, `agent-tool`, `preview-org-button`, `validate-in-preview`, `unknown`. Both are allowlist-gated at the source, an off-list or missing value buckets to `unknown` (a foreign caller cannot inject free text). A native VS Code invocation is inferred (`vscode-ui` + `editor-button` with a URI, else `vscode-ui` + `command-palette`); the `agentforce-vibes` source and the `agent-tool` / `preview-org-button` / `validate-in-preview` triggers only appear once a programmatic caller passes a descriptor. `source` and `trigger` are also on `preview.completed`, so swap the event to break outcomes down by surface.

---

## 11. Triage One Customer's Runs (the global correlation dimensions)

Three non-personal dimensions ride on top of the per-event fields and are the correlation keys for support triage: `projectId` (a one-way SHA-256 hash of the workspace ROOT path, stamped on EVERY event), and `sourceOrgId` / `orgId` (the 18-char source/sandbox org and the minted preview org). The two org IDs are NOT stamped in lockstep: `sourceOrgId` rides once the source org resolves (`preview.completed` including a pre-org `failed` run, `preview.setupStep` including a failed `getOrCreateOrg`, `preview.deployScale`, and `preview.orgInvalidated`), while `orgId` rides only once a preview org is provisioned (so it is absent on any pre-org failure). Keying triage on `sourceOrgId` therefore catches strictly more of a customer's runs than `orgId`. See [Global correlation dimensions](event-catalog.md#global-correlation-dimensions-not-repeated-per-event) for exactly which events carry each. Technique: filter one correlation dimension to a known value from a support report, then list the terminal outcomes newest-first. None of the three is a username, URL, or raw path.

```kql
// One customer's recent preview outcomes, keyed on their source org id.
// Swap sourceOrgId->orgId to match on the minted preview org, or ->projectId for the workspace hash.
let targetOrgId = "00Dxx0000000000AAA";   // the affected org id from the support report
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "preview.completed"
| where timestamp > ago(30d)
| where tostring(customDimensions['sourceOrgId']) == targetOrgId
| extend status     = tostring(customDimensions['status']),
         pluginId   = tostring(customDimensions['pluginId']),
         code       = tostring(customDimensions['code']),
         errorCode  = tostring(customDimensions['errorCode']),
         projectId  = tostring(customDimensions['projectId']),
         orgId      = tostring(customDimensions['orgId']),
         durationMs = todouble(customMeasurements['durationMs'])
| project timestamp, status, pluginId, code, errorCode, projectId, orgId, durationMs
| order by timestamp desc
```

To widen the triage to the whole setup pipeline for that org, run the same `sourceOrgId` filter against `preview.setupStep` (project `step`, `status`, `reused`, and `durationMs`) to see which stage failed; filter on `sourceOrgId` rather than `orgId` here, because a failure in the `getOrCreateOrg` step never minted a preview org, so those failed-stage rows carry `sourceOrgId` but no `orgId`. To break adoption or reliability down by distinct workspace instead of org, add `projectId` to any query: `summarize dcount(tostring(customDimensions['projectId']))` counts unique projects, and `... by tostring(customDimensions['projectId'])` groups any metric per project. The org IDs and `projectId` ride the structured `sendEvent` path (forwarded verbatim, never through the exception sanitizer), so they are always present as sent on the events listed above.

---

## Notes on what is NOT queryable here

- **No single-session trace.** The sister visualizer skill ships a "reconstruct one user journey" query keyed on a `sessionId` (`viz_{uuid}`). Preview has NO session concept and emits no `sessionId`, so that query has no preview equivalent. Do not port it. Correlate preview events by `timestamp`, `user_Id`, and the global `projectId` / `sourceOrgId` / `orgId` dimensions instead (see query 11 and [Global correlation dimensions](event-catalog.md#global-correlation-dimensions-not-repeated-per-event)): `projectId` groups events from one workspace, and the org IDs group events touching one org, so a run's events chain together even without a session id.
- **Pipeline errors are split across two tables.** `preview.pipelineError` sends its sanitized, truncated exception MESSAGE through Core's `sendException`, which App Insights records in the `exceptions` table (not `customEvents`); read the message text there. The queryable-in-`customEvents` artifact is the companion `preview.pipelineError.context` event (a `commandName`), which you can count and slice by `errorType` (`error.constructor.name`, or `typeof` for a non-Error thrown value) and `phase` (`command` vs. `retry`). Query that event for pipeline-error volume and breakdown.
- **Activation failures are not live (deferred).** There is no `preview.activationFailed` event: telemetry only becomes live once `bootstrapTelemetry` has loaded Core, so an activation failure has no live sink. It surfaces analytically as the ABSENCE of a `preview.activated` event; a bootstrap failure is logged locally to the "Metadata Preview" output channel as `Telemetry unavailable: ...`, not to App Insights.

**Need a query that isn't here?** The catalog in [event-catalog.md](event-catalog.md) lists all thirteen events and their exact properties and measurements. Build from the [canonical query skeleton in SKILL.md](../SKILL.md#canonical-query-skeleton) using the same two required filters and the event's documented fields.
