---
name: telemetry-kql
description: Write and debug KQL queries for the Metadata Preview extension's Application Insights telemetry, explain the preview telemetry event model (preview outcomes, reliability, latency, adoption, Fix with Vibes, and settings), and guide adding new instrumentation. Use for anything involving KQL, Kusto, Application Insights, customEvents, product metrics, or the extension's preview.* / settings.* telemetry events.
---

# Telemetry & KQL

Helps you (1) write correct **KQL** queries against this extension's telemetry, (2) understand what preview events exist and what they mean, and (3) add new instrumentation the right way.

**Ground rule, no invention.** Only use event names, properties, and table columns that appear in the [event catalog](references/event-catalog.md) or that you have confirmed in the source files linked below. If a name is not in either place, say so and verify against the code before writing a query, never guess an event, field, or column. See [Anti-assumption guardrail](#anti-assumption-guardrail).

## Telemetry architecture (this repo)

Telemetry flows through a host-agnostic abstraction into Application Insights. The extension does **not** talk to App Insights directly, the connection and key are owned by the Salesforce Core extension:

```
domain / host code
  -> ITelemetry (metadata-preview-core contract; NoOp* fallbacks)
    -> VSCodeTelemetryProvider (extension impl; sanitizes exceptions; never throws)
      -> CoreExtensionService (brokers salesforce.salesforcedx-vscode-core's TelemetryService)
        -> Core sendCommandEvent / sendException
          -> Application Insights (customEvents; exceptions table for sendException)
```

Key locations (verify against these, do not re-document them):

- [packages/metadata-preview-core/src/sdk/telemetry.ts](../../../packages/metadata-preview-core/src/sdk/telemetry.ts), the `ITelemetry` / `ITelemetrySpan` contract, `TelemetrySpan` (auto-emits an event on `end()` with `durationMs` + `status`), and the `NoOp*` fallbacks. Core now emits through this seam: the host injects its provider via `PreviewContext.telemetry`, and the orchestrator emits `preview.setupStep` and `preview.deployScale` (see below). A non-VS-Code host (or disabled telemetry) gets `NoOpTelemetry`, so emitting from core is always safe.
- [packages/metadata-preview-core/src/sdk/telemetryEvents.ts](../../../packages/metadata-preview-core/src/sdk/telemetryEvents.ts), the `CoreTelemetryEvent` name registry (`preview.setupStep`, `preview.deployScale`) and `bucketComponentScale` (the deploy-size bucketer). This is the core-side mirror of the host's `TelemetryEvent` constants; every field these events carry is non-PII by construction.
- [packages/salesforcedx-vscode-metadata-preview/src/telemetry/vscodeTelemetryProvider.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/vscodeTelemetryProvider.ts), implements `ITelemetry`. `sendEvent` delegates to `telemetryService.sendCommandEvent(name, undefined, mergedProps, measurements)`. `sendException` sends the sanitized message via Core's `sendException(name, message)` and emits a companion `${name}.context` event **only when caller `properties` are non-empty**, so do not expect a `*.context` row for a bare exception.
- [packages/salesforcedx-vscode-metadata-preview/src/services/coreExtensionService.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/services/coreExtensionService.ts), obtains `TelemetryService` from the Core extension (`CORE_EXTENSION_ID = 'salesforce.salesforcedx-vscode-core'`, a hard `extensionDependencies` entry).
- [packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts), the hardened exception-message sanitizer and the canonical `TelemetryEvent` name constants.

**Consequences worth knowing:**

- **No KQL, Kusto, Bicep, or dashboard files live in this repo.** The App Insights connection and key are owned by the Salesforce Core extension. Queries are run in the Azure Portal against the shared App Insights resource, and this extension's events are isolated by the `extensionName` custom dimension (NOT `common.extname`, which Core collapses to the pack name, see the scoping note below), not by anything checked in here.
- The production provider is constructed with a **`projectId` default** (see [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)): the SHA-256 hash of the workspace root path, merged into the `customDimensions` of **every** event, host AND core (the same provider is injected into core via `PreviewContext.telemetry`, so core's `preview.setupStep` / `preview.deployScale` carry it too). It is a stable, non-reversible project correlation key for support triage, NOT the path itself. There is still **no default `ext` property**, do not assume one exists. The `projectId` default is present only when a workspace folder is open (effectively always in a real project); with no folder open the provider gets an empty `defaultProps` and `projectId` is simply absent.
- **No spans are emitted in production.** `startSpan` / `withSpan` exist on the provider but [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts) calls none of them. Activation time is a **measurement** (`activationTimeMs` on `preview.activated`), not a span. Do not query for span events such as `extension.activate`.
- Telemetry never throws, every provider method is wrapped in try/catch and no-ops until `bootstrapTelemetry` has loaded Core (and stays no-op if the user opted out). A missing event in App Insights can mean telemetry was disabled or the Core extension was not active, not necessarily a code bug.

## How to query, Application Insights schema

Events land in the **`customEvents`** table. The most important quirk, **the event name is NOT in the top-level `name` column**, it is in `customDimensions['commandName']`.

| Column                               | Contains                                                       | Example                                             |
| :----------------------------------- | :------------------------------------------------------------- | :-------------------------------------------------- |
| `customDimensions['commandName']`    | The event name                                                 | `preview.completed`                                 |
| `customDimensions['extensionName']`  | Extension identifier, **always filter on this**                | `salesforcedx-vscode-metadata-preview`              |
| `customDimensions['common.extname']` | Pack name (Core collapses it, see below), NOT a scoping filter | `salesforcedx-vscode`                               |
| `customDimensions`                   | All string properties (JSON)                                   | `{ "status": "ok", "pluginId": "salesforce.flow" }` |
| `customMeasurements`                 | Numeric measurements (JSON)                                    | `{ "durationMs": 42120 }`                           |
| `timestamp`                          | When the event was sent                                        | `2026-09-22T10:30:00Z`                              |

**Scope on `extensionName`, NOT `common.extname`.** Salesforce Core collapses `common.extname` to the extension-PACK name `salesforcedx-vscode` for any extension whose package `name` starts with `salesforcedx-vscode` (this one does), via Core's `getTelemetryReporterName()`. So our events are stamped `common.extname = 'salesforcedx-vscode'`, SHARED with Core and every pack extension, and a `common.extname == 'salesforcedx-vscode-metadata-preview'` filter matches ZERO rows. The raw, uncollapsed package `name` ([packages/salesforcedx-vscode-metadata-preview/package.json](../../../packages/salesforcedx-vscode-metadata-preview/package.json), `salesforcedx-vscode-metadata-preview`) rides on the `extensionName` custom dimension instead (Core stamps it from the `sendCommandEvent` base properties), so `customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'` is the real scoping filter. The shared `aiKey` (`ec3632a4-df47-47a4-98dc-8134cacbaf7e`) is used by every Salesforce extension, so without the `extensionName` filter you will see other extensions' data. Verified against live Application Insights on 2026-10-07: `customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'` returns rows, while a `customDimensions['common.extname'] == 'salesforcedx-vscode-metadata-preview'` filter returns none.

### The four rules every query must follow

1. **Scope to this extension via `extensionName`** (NOT `common.extname`, which Core collapses to the pack name `salesforcedx-vscode`): `| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'`
2. **Match the event via `commandName`**, not `name`: `| where customDimensions['commandName'] == "preview.completed"`
3. **Bracket notation only**, `customDimensions['pluginId']`, never `customDimensions.pluginId`.
4. **Cast before use**, string props via `tostring(...)`, numeric measurements from `customMeasurements` via `toint(...)` / `todouble(...)`. All boolean properties arrive as the **strings** `"true"` / `"false"`.

### Canonical query skeleton

```kql
customEvents
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
| where customDimensions['commandName'] == "<event.name>"
| where timestamp > ago(30d)
| extend someProp = tostring(customDimensions['<propName>'])
| summarize Count = count() by someProp
| order by Count desc
```

## Event catalog (quick reference)

Thirteen product-metrics events (plus the `preview.pipelineError.context` companion). Eleven are emitted by the **host** ([extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)); two (`preview.setupStep`, `preview.deployScale`) are emitted by **core** ([previewOrchestrator.ts](../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts)) through the injected `ITelemetry`; they still reach the same App Insights `customEvents` table via the same host provider. Full per-event field lists, value-lookup tables, and the exact emit call-site (file:line) are in **[references/event-catalog.md](references/event-catalog.md)**. All boolean property values are the strings `"true"` / `"false"`. Fields marked optional are omitted (not empty) when absent.

**Two correlation dimensions ride on top of the per-event fields below and are NOT repeated per row.** (1) `projectId`, the SHA-256 workspace-path hash, is a provider default on **every** event (host and core), present whenever a workspace folder is open. (2) `sourceOrgId` (source/sandbox org) and `orgId` (minted preview org) ride the org-scoped events, but NOT in lockstep: `sourceOrgId` is stamped once the source org RESOLVES, `orgId` only once a preview org is provisioned. So `sourceOrgId` appears on strictly more rows: `preview.completed` (including a `failed` run whose failure came before a preview org existed), `preview.setupStep` (including a failed `getOrCreateOrg`), `preview.deployScale`, and `preview.orgInvalidated`; whereas `orgId` is absent on any pre-org failure. All three are non-personal, deliberate, and user-approved for support triage; none is a username, org URL, email, path, or free text. Query them with the same `tostring(customDimensions['<name>'])` pattern as any other string property.

| Event                         | When it fires                                         | Key fields                                                                                                                                                                                                               |
| :---------------------------- | :---------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preview.activated`           | Extension finished activating (only AFTER Core loads) | no properties; measures `pluginCount`, `activationTimeMs`                                                                                                                                                                |
| `settings.snapshot`           | Once at activation                                    | `enableFixWithVibes`                                                                                                                                                                                                     |
| `preview.requested`           | User requested a preview ("Preview in Org")           | `hasUri`, `hasFile`, `source`, `trigger`, `pluginId` (optional)                                                                                                                                                          |
| `preview.concurrentRefused`   | A second preview refused while one is running         | no fields, the occurrence itself is the signal                                                                                                                                                                           |
| `preview.completed`           | Terminal outcome of a run (**the primary event**)     | `status` (`ok` / `no-plugin` / `failed`), `isRetry`, `source`, `trigger`, `pluginId` (optional); on `failed` only may also carry `code`, `errorCode`, `retryable`, `fixable`; measures `durationMs`                      |
| `preview.setupStep`           | **(core)** Once per EXECUTED setup step               | `step` (`getOrCreateOrg` / `deployMetadata` / `assignPermissions`), `status` (`success` / `failed`), `reused` (`getOrCreateOrg` only: `"true"` reused a warm org / `"false"` created a fresh one); measures `durationMs` |
| `preview.deployScale`         | **(core)** Once when the deploy step runs             | `scaleBucket` (a coarse component-count bucket, never the exact count)                                                                                                                                                   |
| `preview.orgInvalidated`      | A file delete tore down reusable preview org(s)       | `sourceOrgId` (the source org whose preview orgs were torn down, as a global dimension); measures `orgCount` (how many orgs were torn down)                                                                              |
| `preview.retryInvoked`        | "Try Again" clicked on the error panel                | `pluginId` (optional)                                                                                                                                                                                                    |
| `preview.fixWithVibesInvoked` | "Fix with Vibes" clicked                              | `available`; measures `errorTextLength` (a character COUNT, never the text)                                                                                                                                              |
| `preview.panelClosedByUser`   | User closed the preview panel mid-run                 | no fields                                                                                                                                                                                                                |
| `settings.changed`            | User toggled a setting                                | `settingKey` (currently only `enableFixWithVibes`), `newValue`                                                                                                                                                           |
| `preview.pipelineError`       | Unexpected throw while running a preview (exception)  | sanitized message goes to the **exceptions** table via Core `sendException`; companion `preview.pipelineError.context` in `customEvents` carries `errorType`, `phase` (`command` / `retry`)                              |

`pluginId` is the analytic dimension for "which metadata type", one of a fixed, low-cardinality catalog (verified in [packages/metadata-preview-core/src/plugins/](../../../packages/metadata-preview-core/src/plugins/)): `salesforce.apexclass`, `salesforce.customApplication`, `salesforce.permissionset`, `salesforce.agent`, `salesforce.customobject`, `salesforce.flow`, `salesforce.flexipage`, and `salesforce.home` (the no-file fallback target). The casing is authoritative, do not "correct" it. Preview sends nothing derived from the filename or path, with one deliberate exception: the `projectId` correlation default is the one-way SHA-256 hash of the workspace ROOT path (never a filename, never reversible to the path).

`source` and `trigger` (on `preview.requested` and `preview.completed`) are the analytic dimensions for "who started this preview and from which surface". Both are fixed low-cardinality enums, gated at the source in [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts) so a programmatic caller can NEVER inject free text: an off-list or missing value buckets to the literal `unknown`. `source` is one of `vscode-ui`, `agentforce-vibes`, or `unknown`. `trigger` is one of `editor-button`, `command-palette`, `agent-tool`, `preview-org-button`, `validate-in-preview`, or `unknown`. A native VS Code invocation carries no descriptor and is inferred: `vscode-ui` + `editor-button` when a URI is present (the editor-title button), else `vscode-ui` + `command-palette`.

To read pipeline-error VOLUME and breakdown, query **`preview.pipelineError.context`** in `customEvents` and slice by `errorType` and `phase`, that companion is the queryable artifact. See the [Deferred / not-live](#deferred--not-live-do-not-query-as-if-live) note for the exceptions-table nuance.

**Ready-to-use queries** live in **[references/query-library.md](references/query-library.md)**. Start there before writing from scratch, for events or slices not in that set, build from the skeleton above using the field lists in the event catalog.

### Deferred / not-live, do not query as if live

- **There is no `preview.activationFailed` event.** Chicken-and-egg, telemetry only becomes live once `bootstrapTelemetry` has loaded Core, so an activation failure has no live sink. It surfaces analytically as the **absence** of a `preview.activated` event for that window, a bootstrap failure is logged locally to the "Metadata Preview" output channel as `Telemetry unavailable: ...` and never reaches App Insights.
- **`preview.pipelineError`'s sanitized message is not a customDimension.** Core's `sendException` records it differently from `sendCommandEvent`, typically in the **`exceptions`** table, not `customEvents`. That routing is external to this repo (owned by Core). To read the message text, look in the `exceptions` table in the Portal. The `customEvents`-queryable artifact is `preview.pipelineError.context` (count and slice by `errorType` and `phase`).
- **No spans exist, but per-step timing now does (as events, not spans).** Latency signals: the end-to-end `durationMs` on `preview.completed` (high-signal, because org provisioning can take 15 to 30 min), the per-step `durationMs` on `preview.setupStep` (one per executed setup step, so you can attribute the total to org-create vs. deploy vs. permset), and `activationTimeMs` on `preview.activated`. All three are `customMeasurements`, NOT spans. `startSpan` / `withSpan` still emit nothing in production. Confirm any other timing name against [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts) or [previewOrchestrator.ts](../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts) before querying.

## KQL best practices

**Filtering**

- Always lead with the `extensionName` filter (NOT `common.extname`, see the scoping note above) and the `commandName` filter.
- Add the time filter early (`| where timestamp > ago(30d)`) so it prunes before heavier operators.

**Type conversions** (values arrive as dynamic JSON):

- Strings: `tostring(customDimensions['status'])`, `tostring(customDimensions['pluginId'])`.
- Booleans arrive as strings, compare against `"true"` / `"false"`, e.g. `tostring(customDimensions['isRetry']) == "true"`.
- Whole numbers: `toint(customMeasurements['pluginCount'])`.
- Fractional or large numbers: `todouble(customMeasurements['durationMs'])`.

**Aggregations**

- `count()` for totals, `countif(<cond>)` for conditional counts, `dcount(...)` for distinct counts.
- `make_set(...)` to collect unique values, `startofweek(timestamp)` for weekly rollups.
- Render with `render piechart | barchart | columnchart | timechart with (title="...")`.

## How to help (workflow)

1. **Clarify the goal**, what metric, insight, or debugging question? Map it to a product question if possible (reliability, latency, adoption, Fix with Vibes usage, settings).
2. **Pick the relevant event(s)** from the catalog. If the user names a metric, find which event carries the data (e.g. "preview latency" to `preview.completed.durationMs`, "success rate" to `preview.completed.status`, "which metadata types" to `pluginId`).
3. **Verify names against the code before writing.** Cross-check the event name and every property against [references/event-catalog.md](references/event-catalog.md) or the emit call-site in [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts). If it is not there, stop and confirm, do not invent it.
4. **Build the query incrementally**, following the four rules and the skeleton. Reuse a [query-library](references/query-library.md) entry as the base whenever one fits.
5. **Explain each clause**, what the filter scopes, what the `extend` casts, what the `summarize` groups by.
6. **Offer variations**, different time windows, weekly trend versions, extra `by` dimensions (such as `pluginId`), or a chart rendering.

## Instrumenting new telemetry

When adding telemetry in code, use the `ITelemetry` API (see [telemetry.ts](../../../packages/metadata-preview-core/src/sdk/telemetry.ts)):

| Method                                        | Purpose                                                                                                                                              |
| :-------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sendEvent(name, properties?, measurements?)` | Discrete event. `properties` to `customDimensions`, `measurements` to `customMeasurements`.                                                          |
| `sendException(name, error, properties?)`     | Error / exception tracking. Sends a sanitized message via Core `sendException`, and emits `${name}.context` **only when `properties` is non-empty**. |
| `startSpan(name, properties?)`                | Manual timing (exists, but production emits no spans).                                                                                               |
| `withSpan(name, fn, properties?)`             | Timed async op with automatic `end()` + error recording (exists, but production emits no spans).                                                     |
| `createChild(defaultProperties)`              | Child instance that tags every event with default properties.                                                                                        |
| `isTelemetryEnabled()`                        | Delegates to Core's `isTelemetryExtensionConfigurationEnabled()`, fail-closed.                                                                       |

**Most emit call-sites live in [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)** (the pattern to follow):

- `bootstrapTelemetry` emits `preview.activated`, `settings.snapshot`, and `settings.changed` (from the config-change listener).
- The `sf.metadata.preview` command handler emits `preview.concurrentRefused`, `preview.requested`, `preview.completed` (via the local `emitCompleted` helper), `preview.panelClosedByUser`, `preview.retryInvoked` (in the "Try Again" `onRetry`), and `preview.pipelineError` via `sendException` with `phase: 'command'` on the main path and `phase: 'retry'` inside the void-invoked retry IIFE.
- `fixWithVibes` emits `preview.fixWithVibesInvoked`.
- The file-watcher's `onDidDelete` emits `preview.orgInvalidated`, but ONLY when `engine.deleteAll()` reports it actually tore down at least one org (`orgCount > 0`); `deleteAll` returns `{ count, sourceOrgId }`, and the host stamps `sourceOrgId` on the event (always present when `count > 0`).

**Two events are emitted by CORE, not the host:** the orchestrator in [previewOrchestrator.ts](../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts) emits `preview.setupStep` (once per executed step, inside the step loop) and `preview.deployScale` (once when the deploy step runs) through the `ITelemetry` the host injected via `PreviewContext.telemetry`. Their name constants live in [telemetryEvents.ts](../../../packages/metadata-preview-core/src/sdk/telemetryEvents.ts) (`CoreTelemetryEvent`), not `sanitize.ts`. When adding a new CORE event, add its constant there; when adding a new HOST event, add it to `TelemetryEvent` in `sanitize.ts`.

The publishing seam and message scrubbing live in [vscodeTelemetryProvider.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/vscodeTelemetryProvider.ts) and [sanitize.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts). Do not hardcode a new event string, add it to the right registry (`TelemetryEvent` for host events, `CoreTelemetryEvent` for core events).

**PII rules (mandatory, telemetry leaves the user's machine):**

- Only **low-cardinality enums, booleans, codes, and numeric measurements**, plus the two deliberate correlation identifiers below. No raw file paths, filenames, org URLs, usernames, emails, tokens, or metadata content. Preview never sends anything derived from the filename or path, it sends `pluginId` (a fixed catalog ID) instead.
- **Two deliberate, user-approved non-personal identifiers ARE captured for support triage** (do not "fix" them as PII violations): (a) `projectId`, the one-way SHA-256 hash of the workspace root path, a provider `defaultProps` default on every event (the raw path never leaves the machine and the hash is not reversible); and (b) `sourceOrgId` / `orgId`, the source/sandbox org and the minted preview org as non-personal 18-char Salesforce org IDs, stamped where each is known. They are NOT stamped in lockstep: `sourceOrgId` rides once the source org resolves (so it also reaches a pre-org `failed` `preview.completed`, a failed `getOrCreateOrg` `preview.setupStep`, and `preview.orgInvalidated`), while `orgId` rides only once a preview org is provisioned (`preview.completed` for an ok/post-org run, the core `preview.setupStep` / `preview.deployScale`). Org IDs ride structured `sendEvent` properties (forwarded verbatim, never the sanitized free-text path), and neither identifier is a username, org URL, email, path, or credential.
- `source` and `trigger` are **allowlist-gated at the source**, `resolveInvocation` in [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts) validates each field independently against the fixed `PREVIEW_SOURCES` / `PREVIEW_TRIGGERS` sets, so an off-list or missing value buckets to the literal `unknown`. A programmatic caller (including Agentforce Vibes) can never inject free text through the descriptor.
- `scaleBucket` on `preview.deployScale` is a **coarse bucket, never the exact component count**, `bucketComponentScale` in [telemetryEvents.ts](../../../packages/metadata-preview-core/src/sdk/telemetryEvents.ts) maps the raw total to one of `1-10` / `11-50` / `51-200` / `201-500` / `500+`. The exact count never leaves the machine.
- `reason`, `detail`, and `frontdoorUrl` are **never** emitted.
- `errorCode` on `preview.completed` is a server-originated Salesforce StatusCode, gated to `/^[A-Z0-9_]+$/` at the source, anything else buckets to the literal `OTHER`. `code` is our own local failure enum.
- The one free-text path is the `preview.pipelineError` exception message, run through the hardened sanitizer in [sanitize.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts), emails to `[email]`, URLs (including my.salesforce.com / lightning.force.com / force.com) to `[url]`, absolute, home, and `~` paths (including folder names with spaces) to `[path]`, bare metadata filenames to `[file]`, Salesforce API / component names to `[name]`, 15- and 18-char Salesforce IDs to `[id]`, then whitespace-collapse and truncate to 500 chars. `sanitizeProperties` applies the same scrub to every `.context` property value.
- Consent is fully delegated to Core's `isTelemetryExtensionConfigurationEnabled()` (honors VS Code `telemetry.telemetryLevel` AND `salesforcedx-vscode-core.telemetry.enabled`), fail-closed. No separate opt-out setting is added.

## Anti-assumption guardrail

The user's hard requirement is that this skill contains **no assumptions**. Enforce it, and beware that this skill was ported from the sister "salesforce-metadata-visualizer" repo, whose events are **different**. Do not let visualizer names leak in:

- Every event name, property, measurement, and table column you output must be traceable to [references/event-catalog.md](references/event-catalog.md), [references/query-library.md](references/query-library.md), or a source file you have read.
- **`projectId`, `sourceOrgId`, and `orgId` ARE real, deliberate dimensions** (the SHA-256 project key and the source/preview org IDs), not inventions to reject: `projectId` on every event, `sourceOrgId` once the source org resolves (including a pre-org failure and `preview.orgInvalidated`), `orgId` once a preview org is provisioned. They are the only identifiers beyond the anonymized platform `user_Id`; treat them as valid query dimensions.
- **No sessions exist here.** There is no `sessionId`, no `viz_{uuid}`, no `session.started` / `session.fileSwitch` / `session.contextPreserved` / `session.ended`, and no `panel.moved`. A "single-session trace" query has no preview equivalent.
- **No `command.executed` / `command.error` events**, no `commandId` dimension, no `entryPoint` dimension. The command IDs (`sf.metadata.preview`, and the deliberately un-instrumented probes `sf.metadata.preview.isSupported` and `sf.metadata.preview.hasValidOrg`) are never emitted as telemetry dimensions.
- **No `metadataType` or `fileExtension` dimensions.** Preview sends `pluginId` (a fixed catalog ID) and nothing derived from the filename or path, with the single deliberate exception of the `projectId` correlation default (a one-way SHA-256 hash of the workspace ROOT path, per the bullet above), never a filename and never the raw path.
- The only tracked setting is `enableFixWithVibes`, there is no `autoLoadVisualization`.
- If asked about something not covered (a new event, a metric with no backing event, a render-timing query, an activation-failure event), **say it is not confirmed** and verify against the code (grep the emit sites in [extension.ts](../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)) before answering.
- **`source` / `trigger` are fixed enums, not free text.** `source` is one of `vscode-ui`, `agentforce-vibes`, `unknown`. `trigger` is one of `editor-button`, `command-palette`, `agent-tool`, `preview-org-button`, `validate-in-preview`, `unknown`. Do not invent other values, an off-list value never reaches App Insights (it buckets to `unknown` at the source).
- **`source: 'agentforce-vibes'` is an attribution VALUE on THIS extension's own events**, it does NOT mean the row came from the Agentforce Vibes extension. When AFV invokes preview it passes a `{source, trigger}` descriptor into `sf.metadata.preview`, so the `preview.requested` / `preview.completed` row still carries `extensionName == 'salesforcedx-vscode-metadata-preview'` (this extension), just with `source == 'agentforce-vibes'`. Do not confuse this with the AFV extension's own telemetry.
- Do not import conventions from other extensions. The Agentforce Vibes extension uses a different identifier (`salesforcedx-einstein-gpt`) and unrelated events, none of those apply here. This extension's scoping identifier is the `extensionName` dimension value `salesforcedx-vscode-metadata-preview`; its `common.extname` is the collapsed pack name `salesforcedx-vscode` (shared with Core), so never scope on `common.extname`.
