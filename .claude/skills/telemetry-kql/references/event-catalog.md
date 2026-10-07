# Event Catalog

Full field reference for the Metadata Preview extension's telemetry events. Every event here is cross-checked against its emit call-site in the source, cited as a link. Thirteen product-metrics events plus one companion event. All the `sendCommandEvent`-based events plus the `preview.pipelineError.context` companion land in the App Insights `customEvents` table, where the event name lives in `customDimensions['commandName']`, never in the top-level `name` column. `preview.pipelineError` is sent through Core's `sendException` and routes to the `exceptions` table instead (see [preview.pipelineError](#previewpipelineerror)).

**Two events are emitted by CORE, not the host.** `preview.setupStep` and `preview.deployScale` are emitted by the orchestrator in [packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts](../../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts) through the `ITelemetry` the host injected (via `PreviewContext.telemetry`). They still reach the same `customEvents` table via the same host provider. Their name constants live in [packages/metadata-preview-core/src/sdk/telemetryEvents.ts](../../../../packages/metadata-preview-core/src/sdk/telemetryEvents.ts) (`CoreTelemetryEvent`), not `sanitize.ts`. Every other event is host-emitted from [extension.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

Read string fields via `customDimensions['<name>']` (bracket notation only) and numeric fields via `customMeasurements['<name>']`. Cast before use: `tostring(...)` for dimensions, `toint(...)` / `todouble(...)` for measurements. All boolean properties are the STRINGS `"true"` / `"false"`, never real booleans. See [../SKILL.md](../SKILL.md) for the scoping and schema rules, and [query-library.md](query-library.md) for ready-made queries. Three correlation dimensions (`projectId` on every event, plus `sourceOrgId` / `orgId` where an org exists in a run) ride on top of the per-event fields and are documented once in [Global correlation dimensions](#global-correlation-dimensions-not-repeated-per-event) rather than repeated in each table below.

Line numbers reflect the code at the time of writing. If they drift, search the event-name constant to relocate the call-site: host events are the `TelemetryEvent.*` constants in [packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts) (emitted from [extension.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)); core events are the `CoreTelemetryEvent.*` constants in [telemetryEvents.ts](../../../../packages/metadata-preview-core/src/sdk/telemetryEvents.ts) (emitted from [previewOrchestrator.ts](../../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts)).

## Global correlation dimensions (not repeated per event)

Beyond the per-event fields documented below, the provider stamps deliberate, non-personal identifiers for support triage. They are user-approved and are NOT PII: none is a username, org URL, email, path, or free text. Read each with `tostring(customDimensions['<name>'])` like any other string property.

| Dimension     | On which events                                                                           | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :------------ | :---------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `projectId`   | Every `customEvents` event (host AND core)                                                | The SHA-256 hash of the workspace ROOT path, merged in as a `VSCodeTelemetryProvider` `defaultProps` default at [extension.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts). A stable, one-way project key: the raw path never leaves the machine and the hash is not reversible. Present whenever a workspace folder is open (effectively always in a real project); absent when none is. One exception: the `preview.pipelineError` **exception record** is sent through Core's `sendException` WITHOUT `defaultProps`, so the `exceptions`-table row carries no `projectId`; it rides the sanitized `preview.pipelineError.context` companion (in `customEvents`) instead, where it survives unchanged (a 64-char hex run has no 15/18-char word boundary for the ID scrub to match). So filter pipeline errors by `projectId` on the `.context` event, not the `exceptions` row. |
| `sourceOrgId` | `preview.completed`, `preview.setupStep`, `preview.deployScale`, `preview.orgInvalidated` | The source/sandbox org the preview is built from, an 18-char Salesforce org ID. Present once the source org RESOLVES, which is earlier than `orgId`: it survives a failure BEFORE a preview org is provisioned (creation rejected, transient reuse error), so a `failed` `preview.completed` or a failed `getOrCreateOrg` `preview.setupStep` still carries it. Also stamped on `preview.orgInvalidated` (the source org whose preview orgs a file-delete tore down). Absent only when the source org never resolved (e.g. no org selected) and on `no-plugin`. `sourceOrgId` therefore appears on strictly MORE rows than `orgId`.                                                                                                                                                                                                                                                                                 |
| `orgId`       | `preview.completed` (once provisioned), `preview.setupStep`, `preview.deployScale`        | The minted preview org, an 18-char Salesforce org ID. Present once a preview org is in scope at emit time: on `preview.completed` for an `ok` run and a failure that got PAST org creation; on `preview.setupStep` / `preview.deployScale` from the get-or-create-org step (once it succeeds) onward. Absent whenever the run failed before a preview org existed, so a pre-org failure carries `sourceOrgId` but no `orgId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Terminology

| Term                 | Definition                                                                                                                                                                                                                                                |
| :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Event name**       | The value in `customDimensions['commandName']` (e.g. `preview.completed`). Match on this, not on the top-level `name` column.                                                                                                                             |
| **Property**         | A string key/value in `customDimensions`. Booleans are stringified (`"true"` / `"false"`).                                                                                                                                                                |
| **Measurement**      | A numeric key/value in `customMeasurements`.                                                                                                                                                                                                              |
| **Plugin**           | A preview module for one metadata type, identified by a fixed catalog `pluginId` (e.g. `salesforce.flow`). See the [pluginId catalog](#pluginid-catalog) below. The extension NEVER emits anything derived from the filename or path, only this fixed ID. |
| **Terminal outcome** | The single [preview.completed](#previewcompleted) event that records how a run ended (`ok`, `no-plugin`, or `failed`). This is the primary analytic event.                                                                                                |
| **Retry**            | A re-run of the same preview via the "Try Again" button on the error panel. Recorded by [preview.retryInvoked](#previewretryinvoked) and, on completion, a second [preview.completed](#previewcompleted) with `isRetry == "true"`.                        |

Every event is scoped to this extension. Prefix every query with the scoping filter. Scope on the `extensionName` custom dimension, NOT `common.extname`: Salesforce Core collapses `common.extname` to the pack name `salesforcedx-vscode` for this extension (any package `name` starting with `salesforcedx-vscode`), so a `common.extname == 'salesforcedx-vscode-metadata-preview'` filter matches nothing (see [../SKILL.md](../SKILL.md) for the full note).

```kql
| where customDimensions['extensionName'] == 'salesforcedx-vscode-metadata-preview'
```

---

## Lifecycle and settings events

### preview.activated

Fires once when the extension finishes activating. It is emitted only AFTER the Salesforce Core extension loads inside `bootstrapTelemetry`, because telemetry has no live sink until Core is brokered (see [Deferred / not-tracked](#deferred--not-tracked)). Emitted at [extension.ts:89](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

Properties: NONE.

| Measurement        | Type | Notes                                                                                                    |
| :----------------- | :--- | :------------------------------------------------------------------------------------------------------- |
| `pluginCount`      | int  | Number of registered preview plugins at activation (`getAllPlugins().length`).                           |
| `activationTimeMs` | int  | End-to-end activation cost, from `activate` entry to telemetry-ready. This is a measurement, NOT a span. |

### settings.snapshot

Fires once at activation, right after [preview.activated](#previewactivated), capturing the current value of the one non-identifying setting the extension exposes. Emitted at [extension.ts:93](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

| Property             | Values               | Notes                                                                                               |
| :------------------- | :------------------- | :-------------------------------------------------------------------------------------------------- |
| `enableFixWithVibes` | `"true"` / `"false"` | Stringified value of the `salesforce.metadataPreview.enableFixWithVibes` setting (default `false`). |

Measurements: none.

### settings.changed

Fires when the user toggles a tracked setting. Currently the only tracked setting is `enableFixWithVibes`. Emitted at [extension.ts:101](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

| Property     | Values                 | Notes                                               |
| :----------- | :--------------------- | :-------------------------------------------------- |
| `settingKey` | `"enableFixWithVibes"` | The setting that changed (currently only this one). |
| `newValue`   | `"true"` / `"false"`   | Stringified new value.                              |

Measurements: none.

### preview.orgInvalidated

Fires when a workspace file delete tears down the reusable preview org(s), so the next preview must rebuild a fresh org. Emitted from the file-watcher's `onDidDelete` at [extension.ts:542](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts), but ONLY when `engine.deleteAll()` reports it actually invalidated at least one org (`orgCount > 0`). A delete that tears down nothing (no live preview org) emits nothing, and a `deleteAll` that throws is logged to the output channel and never emits (telemetry never breaks the delete path).

Properties: `sourceOrgId` (the source/sandbox org whose preview orgs were torn down) rides along as a global correlation dimension whenever `deleteAll` resolved it, which it always has when `orgCount > 0` (matching the orgs to delete requires the source org to have resolved); see [Global correlation dimensions](#global-correlation-dimensions-not-repeated-per-event). No other per-event properties.

| Measurement | Type | Notes                                                                                                  |
| :---------- | :--- | :----------------------------------------------------------------------------------------------------- |
| `orgCount`  | int  | How many reusable preview orgs the delete tore down. Always `>= 1` (the event is not emitted for `0`). |

---

## Preview run events

### preview.requested

Fires when the user requests a preview ("Preview in Org"). Emitted at [extension.ts:288](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts), after the concurrency guard and before the pipeline runs.

| Property   | Values                                                                                                        | Notes                                                                                                                                                            |
| :--------- | :------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hasUri`   | `"true"` / `"false"`                                                                                          | Whether the command was invoked with an explicit target URI (the editor title button and the right-click context menu supply one; the command palette does not). |
| `hasFile`  | `"true"` / `"false"`                                                                                          | Whether a file path was ultimately resolved (from the URI or the active editor) vs. the org-home fallback.                                                       |
| `source`   | `vscode-ui` / `agentforce-vibes` / `unknown`                                                                  | WHO started the preview. See [source and trigger](#source-and-trigger) below.                                                                                    |
| `trigger`  | `editor-button` / `command-palette` / `agent-tool` / `preview-org-button` / `validate-in-preview` / `unknown` | WHICH surface started it. See [source and trigger](#source-and-trigger) below.                                                                                   |
| `pluginId` | catalog value (see [pluginId catalog](#pluginid-catalog))                                                     | OPTIONAL. Omitted when the file type is unsupported (no plugin handles it). Set to `salesforce.home` for a no-file invocation.                                   |

Measurements: none.

### preview.concurrentRefused

Fires when a second preview is refused while one is already running. The occurrence itself is the signal. Emitted at [extension.ts:262](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

Properties: NONE. Measurements: none.

### preview.completed

The terminal outcome of a run, and the primary analytic event. Emitted for every run that reaches a result (both the first run and any "Try Again" retry) via the `emitCompleted` helper, at [extension.ts:327](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts). `source` and `trigger` are carried through from the same run's [preview.requested](#previewrequested) (the helper closes over them), so a `preview.completed` can always be attributed to a surface without joining. It also carries `sourceOrgId` once the source org resolved (an `ok` run, AND a `failed` run even when the failure came before a preview org was minted) and `orgId` once a preview org was provisioned (an `ok` run and a failure that got past org creation), so a pre-org failure carries `sourceOrgId` but no `orgId`; see [Global correlation dimensions](#global-correlation-dimensions-not-repeated-per-event).

| Property   | Values                                                                                                        | Notes                                                                                                                                            |
| :--------- | :------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`   | `"ok"` / `"no-plugin"` / `"failed"`                                                                           | The terminal status of the run. See the status enum below.                                                                                       |
| `isRetry`  | `"true"` / `"false"`                                                                                          | `"true"` when emitted from the "Try Again" retry path, `"false"` on the first run.                                                               |
| `source`   | `vscode-ui` / `agentforce-vibes` / `unknown`                                                                  | WHO started the preview, carried through from this run's [preview.requested](#previewrequested). See [source and trigger](#source-and-trigger).  |
| `trigger`  | `editor-button` / `command-palette` / `agent-tool` / `preview-org-button` / `validate-in-preview` / `unknown` | WHICH surface started it, carried through from this run's [preview.requested](#previewrequested). See [source and trigger](#source-and-trigger). |
| `pluginId` | catalog value (see [pluginId catalog](#pluginid-catalog))                                                     | OPTIONAL. Omitted for an unsupported file type; `salesforce.home` for a no-file run.                                                             |

| Measurement  | Type | Notes                                                                                                                             |
| :----------- | :--- | :-------------------------------------------------------------------------------------------------------------------------------- |
| `durationMs` | int  | Wall-clock time from just before the pipeline runs to the result. High-signal because org provisioning can take 15 to 30 minutes. |

**Status enum:**

| `status`    | Meaning                                                                                                                                                                      |
| :---------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok`        | The pipeline succeeded; the frontdoor URL was handed off to Simple Browser (VS Code) to open the preview.                                                                    |
| `no-plugin` | No plugin handles the file. The engine already surfaced a toast; no error panel is shown.                                                                                    |
| `failed`    | The pipeline threw or a step failed. The panel transitions in place to a rich error state with a "Try Again" button. Only this status carries the failure classifiers below. |

**Failure-only classifiers (present ONLY when `status == "failed"`):**

| Property    | Values                                              | Notes                                                                                                                                                                                                                                                                   |
| :---------- | :-------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`      | our own local failure enum                          | A machine-readable failure `code` threaded from a typed preview-org error. Present only when a typed error was raised. It is our own low-cardinality enum, so it carries no shape gate.                                                                                 |
| `errorCode` | a Salesforce `StatusCode`, or the literal `"OTHER"` | A server-originated Salesforce StatusCode passthrough. It is gated at the source to `/^[A-Z0-9_]+$/`; any value that fails that shape buckets to the literal `"OTHER"` so a contract violation can never emit free text. Present only when the typed error carried one. |
| `retryable` | `"true"` / `"false"`                                | Stringified. Present only when the typed error set it.                                                                                                                                                                                                                  |
| `fixable`   | `"true"` / `"false"`                                | Stringified. The deploy step's agent-repairable flag; present only when the failing step set it. Typed preview-org lifecycle errors leave it undefined (those are not user-code errors an agent can repair).                                                            |

Note: `reason`, `detail`, and `frontdoorUrl` are carried on the internal `PreviewResult` but are NEVER emitted as telemetry (see [Deferred / not-tracked](#deferred--not-tracked)).

### preview.retryInvoked

Fires when the user clicks "Try Again" on the error panel, before the retry runs. Emitted at [extension.ts:394](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts). The retry's own outcome lands on a second [preview.completed](#previewcompleted) with `isRetry == "true"`.

| Property   | Values                                                    | Notes                                                                                |
| :--------- | :-------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| `pluginId` | catalog value (see [pluginId catalog](#pluginid-catalog)) | OPTIONAL. Omitted for an unsupported file type; `salesforce.home` for a no-file run. |

Measurements: none.

### preview.fixWithVibesInvoked

Fires when the user clicks "Fix with Vibes" on the error panel, which hands the deploy error text to Agentforce Vibes' composer. Emitted at [extension.ts:206](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

| Property    | Values               | Notes                                                                                                                                                              |
| :---------- | :------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `available` | `"true"` / `"false"` | Whether the Agentforce Vibes command resolved, i.e. AFV was installed AND ready. The try/catch around the command invocation is the authoritative readiness check. |

| Measurement       | Type | Notes                                                       |
| :---------------- | :--- | :---------------------------------------------------------- |
| `errorTextLength` | int  | A COUNT of characters handed to AFV, NEVER the text itself. |

### preview.panelClosedByUser

Fires when the user closes the preview panel while a run is still in flight (org create / deploy continues in the background). Emitted at [extension.ts:348](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts).

Properties: NONE. Measurements: none.

---

## Core pipeline events (emitted by core)

These two events are emitted by the orchestrator in [previewOrchestrator.ts](../../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts), through the `ITelemetry` the host injected. They still land in `customEvents` via the host provider. Every field is non-PII by construction: fixed enums, a fixed bucket, and a numeric duration, plus the non-personal `projectId` / `sourceOrgId` / `orgId` correlation dimensions (see [Global correlation dimensions](#global-correlation-dimensions-not-repeated-per-event)).

### preview.setupStep

Fires once per EXECUTED setup step, inside the orchestrator's step loop. A SKIPPED step emits nothing (a step whose `shouldExecute` returns false is not counted). Emitted at [previewOrchestrator.ts:190](../../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts). Because the loop stops at the first failure, no `preview.setupStep` is emitted for steps past a failed one. The `getOrCreateOrg` step additionally carries a `reused` flag (create-vs-reuse) when the decision was captured.

| Property | Values                                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| :------- | :-------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `step`   | `getOrCreateOrg` / `deployMetadata` / `assignPermissions` | The fixed `StepName` of the executed step.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `status` | `success` / `failed`                                      | Derived from the step's `result.success`, NOT from a thrown error (steps catch-and-return their failures, so a failed step would otherwise look successful).                                                                                                                                                                                                                                                                                                 |
| `reused` | `"true"` / `"false"`                                      | ONLY on the `getOrCreateOrg` step, and only when the create-vs-reuse decision was made: `"true"` when an existing warm org was reused (near-instant), `"false"` when a fresh org was created (the slow provisioning path). The `reused` flag is itself a boolean string only, never an org id, URL, or username (the org IDs ride separately as the global `sourceOrgId` / `orgId` dimensions). Absent on the other steps and when no decision was captured. |

| Measurement  | Type | Notes                                                                                                                                                                                      |
| :----------- | :--- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `durationMs` | int  | The step's own wall-clock cost. For `deployMetadata` this is the deploy's start-to-end time; summing the per-step durations attributes the total run to org-create vs. deploy vs. permset. |

### preview.deployScale

Fires once when the `deployMetadata` step runs and a positive component total is available, carrying a coarse size bucket (never the exact count, so it cannot fingerprint a project) plus the global org-id dimensions. Emitted whether the deploy SUCCEEDED (the `DeployResult` rides on `result.data.deployResult`) or FAILED (the raw `DeployResult` rides on `result.error`); it is skipped only when no positive total is readable. Emitted at [previewOrchestrator.ts:202](../../../../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts).

| Property      | Values                                           | Notes                                                                                                                                                                                                                                          |
| :------------ | :----------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scaleBucket` | `1-10` / `11-50` / `51-200` / `201-500` / `500+` | The deploy's total component count mapped by `bucketComponentScale` in [telemetryEvents.ts](../../../../packages/metadata-preview-core/src/sdk/telemetryEvents.ts). Deliberately lossy: reports the order of magnitude, never the exact count. |

Measurements: none.

---

## Error and exception events

### preview.pipelineError

An unexpected throw while running a preview (the exception path). It is emitted via `provider.sendException(name, error, { phase })`, NOT `sendEvent`. There are two call-sites:

- Command path, `phase == "command"`: emitted at [extension.ts:439](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts). Realistically this is the Simple Browser hand-off rejecting AFTER `emitCompleted` already recorded a successful run.
- Retry path, `phase == "retry"`: emitted at [extension.ts:402](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts), a throw inside the void-invoked "Try Again" IIFE.

The error MESSAGE is run through the hardened sanitizer (emails, URLs, paths, filenames, API names, and Salesforce IDs scrubbed; whitespace collapsed; truncated to 500 chars) in [sanitize.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/sanitize.ts), then sent through Core's `sendException(name, message)` in [vscodeTelemetryProvider.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/vscodeTelemetryProvider.ts).

**Related exceptions (routing, be precise):** Core's `sendException` records the sanitized message differently from `sendCommandEvent`. App Insights typically routes it to the `exceptions` table, NOT `customEvents`. That routing is owned by the Salesforce Core extension and is external to this repo, so the sanitized message is NOT a `customEvents` customDimension. To read the message text, look in the `exceptions` table in the Azure Portal. The artifact you can count and slice inside `customEvents` is the companion `preview.pipelineError.context` event below.

### preview.pipelineError.context

A companion `customEvents` event emitted (via `sendCommandEvent`) ONLY because the caller passed context properties. It is emitted from the provider's `sendException` at [vscodeTelemetryProvider.ts:71](../../../../packages/salesforcedx-vscode-metadata-preview/src/telemetry/vscodeTelemetryProvider.ts). This is the event to query for pipeline-error volume and breakdown.

| Property    | Values                                       | Notes                                                                                                                                                                                                           |
| :---------- | :------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `errorType` | e.g. `"Error"`, `"TypeError"`, or `"string"` | `error.constructor.name` for an `Error` instance, or `typeof error` for a non-`Error` thrown value. Also sanitized (defense in depth).                                                                          |
| `phase`     | `"command"` / `"retry"`                      | `"command"` = a throw on the main command path (realistically the Simple Browser hand-off rejecting after a successful run was already recorded); `"retry"` = a throw inside the void-invoked "Try Again" IIFE. |

Measurements: none.

---

## pluginId catalog

The fixed, low-cardinality `pluginId` values are the analytic dimension for "which metadata type". The exact casing is authoritative (verified in [packages/metadata-preview-core/src/plugins/](../../../../packages/metadata-preview-core/src/plugins/)). Use these exact strings in every query; do NOT "correct" the casing.

| `pluginId`                     | Human name         | Casing note                 |
| :----------------------------- | :----------------- | :-------------------------- |
| `salesforce.apexclass`         | Apex Class         | lowercase                   |
| `salesforce.customApplication` | Custom Application | camelCase                   |
| `salesforce.permissionset`     | Permission Set     | lowercase                   |
| `salesforce.agent`             | Agent              |                             |
| `salesforce.customobject`      | Custom Object      | lowercase                   |
| `salesforce.flow`              | Flow               |                             |
| `salesforce.flexipage`         | Lightning Page     | lowercase                   |
| `salesforce.home`              | Preview Org Home   | the no-file fallback target |

`pluginId` appears on [preview.requested](#previewrequested), [preview.completed](#previewcompleted), and [preview.retryInvoked](#previewretryinvoked), and is OPTIONAL on all three (omitted for an unsupported file type).

---

## source and trigger

The analytic dimensions for "who started this preview and from which surface", carried on [preview.requested](#previewrequested) and [preview.completed](#previewcompleted). Both are fixed, low-cardinality enums, resolved by `resolveInvocation` in [extension.ts](../../../../packages/salesforcedx-vscode-metadata-preview/src/extension.ts). A PROGRAMMATIC caller (e.g. Agentforce Vibes) passes a `{ source, trigger }` descriptor as the preview command's second argument; each field is validated INDEPENDENTLY against a fixed allowlist so a foreign caller can NEVER inject free text, an off-list or missing field buckets to the literal `unknown`. A NATIVE VS Code menu invocation carries no `{ source, trigger }` descriptor (it may receive VS Code's own context object, but never that descriptor) and is inferred from URI presence: `vscode-ui` + `editor-button` when a URI is present (the editor-title button), else `vscode-ui` + `command-palette`.

| `source`           | Meaning                                                                                                                                                                                                                                           |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vscode-ui`        | Started from this extension's own VS Code UI (a native menu surface, or an explicit descriptor).                                                                                                                                                  |
| `agentforce-vibes` | Started programmatically by the Agentforce Vibes extension. This is an attribution VALUE on THIS extension's event, the row still carries `extensionName == 'salesforcedx-vscode-metadata-preview'`; it is NOT the AFV extension's own telemetry. |
| `unknown`          | The descriptor's `source` was off-list or missing (bucketed at the source).                                                                                                                                                                       |

| `trigger`             | Meaning                                                                                         |
| :-------------------- | :---------------------------------------------------------------------------------------------- |
| `editor-button`       | The editor-title "Preview in Org" button (a native URI invocation, inferred).                   |
| `command-palette`     | The command palette (a native no-URI invocation, inferred).                                     |
| `agent-tool`          | Programmatic, from an Agentforce Vibes agent tool.                                              |
| `preview-org-button`  | Programmatic, from the AFV "Create Preview Org" / "Open Preview Org" row (one row, two states). |
| `validate-in-preview` | Programmatic, from the AFV "Validate in Preview" file chip.                                     |
| `unknown`             | The descriptor's `trigger` was off-list or missing (bucketed at the source).                    |

Note: the native inference only applies to a descriptor-LESS call. If a descriptor is present but partial (e.g. `source` only), the missing field buckets to `unknown`, it does NOT fall back to URI-based inference. The `agent-tool` / `preview-org-button` / `validate-in-preview` triggers are only produced by a programmatic caller, so until the AFV side passes a descriptor they will not appear.

---

## Deferred / not-tracked

These are deliberately absent. Do not query for them; do not assume they exist.

- **reason / detail / frontdoorUrl are NEVER emitted.** They live on the internal `PreviewResult` but are excluded from every telemetry event to keep free text and URLs off the wire. On a failure, only the enums, booleans, and codes on [preview.completed](#previewcompleted) are sent.
- **No activation-failed event.** Telemetry is live only once `bootstrapTelemetry` has loaded Core, so an activation failure has no live sink and cannot emit. It surfaces analytically as the ABSENCE of a [preview.activated](#previewactivated) event; a bootstrap failure is logged to the "Metadata Preview" output channel as `Telemetry unavailable: ...`. This is a deferred, not-live signal, not a queryable event.
- **No spans in production.** `startSpan` / `withSpan` exist on the provider but neither the extension nor the core calls them. There is no `extension.activate` span or any other. Timing is carried as MEASUREMENTS, never spans: `activationTimeMs` on [preview.activated](#previewactivated), the end-to-end `durationMs` on [preview.completed](#previewcompleted), and the per-step `durationMs` on [preview.setupStep](#previewsetupstep). Query the measurements, do not look for span events.
- **No sessions.** There is no session concept, no `sessionId`, and no `session.*` or `panel.moved` events. A preview is a one-shot run recorded by [preview.requested](#previewrequested) plus [preview.completed](#previewcompleted), not a long-lived session.
- **No command.executed / command.error events, no `commandId` / `entryPoint` dimensions.** The invocation surface is captured by the `hasUri` boolean on [preview.requested](#previewrequested), not by a command ID or an entry-point label.
- **No `metadataType` or `fileExtension` dimensions.** The extension sends the fixed catalog `pluginId` instead, and nothing derived from the filename or path, with the single deliberate exception of `projectId` (the one-way SHA-256 hash of the workspace ROOT path, a global correlation default; see [Global correlation dimensions](#global-correlation-dimensions-not-repeated-per-event)). The raw path and any filename are still never sent.
- **Probe commands not instrumented.** `sf.metadata.preview.isSupported` and `sf.metadata.preview.hasValidOrg` are programmatic-only probes (no palette entry). They are deliberately NOT instrumented (high-frequency, low analytic value). Only the user-facing `sf.metadata.preview` command emits telemetry, and even then via the events above, not as a command ID.
