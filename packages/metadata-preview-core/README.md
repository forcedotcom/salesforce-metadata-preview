# @salesforce/metadata-preview-core

Host-agnostic SDK and runtime for Salesforce metadata preview workflows. Hosts (VS Code, server-side, etc.) implement a small set of interfaces (`IPreviewStorage`, `IProjectFiles`, `getSourceConnection`) and call the engine to drive end-to-end preview pipelines.

The package exposes:

- `PreviewEngine` — the high-level facade hosts construct.
- The host-implemented contracts: `IPreviewStorage`, `IProjectFiles`, `ILogger`, `IUIService`, `PreviewContext`, `PreviewOrgRecord`.
  - `IUIService` carries an **optional** `reportStage?(stage: { index: number; total: number; label: string })`. The engine emits it via optional chaining as each real pipeline stage fires (org create/reuse, conditional deploy, conditional perms, and the final "Grabbing the metadata URL..."), so a host can render a "Stage `index` of `total`" indicator. `total` is **dynamic / per-invocation** — a warm org that skips deploy/perms reports a smaller total than a cold first preview (M ranges 2–4). Hosts that don't render structured progress may omit `reportStage` entirely; this is a non-breaking, additive addition and such hosts simply keep seeing the `withProgress` toasts.
- The plugin-author surface: `PreviewPlugin`, `PluginMetadata`, `PluginOrgContext`, `SObjectRecord`, `SalesforceError` / `isSalesforceError`. (Plugins log via `orgContext.logger` — the engine-supplied, per-plugin-tagged `ILogger` on `PluginOrgContext`.)
- The typed preview-org error hierarchy and helpers: `PreviewOrgError` (abstract base), `PreviewOrgIneligibleError`, `PreviewOrgTemporarilyUnavailableError`, `PreviewOrgCreationFailedError`, `PreviewOrgExpiredError`, the guards `isPreviewOrgError` / `isRetryablePreviewOrgError`, and the constants `PREVIEW_TEMPORARILY_UNAVAILABLE_CODE`, `PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE`, `PREVIEW_ELIGIBILITY_MESSAGES`. (`preview()` itself returns `{ status: 'failed', reason }`; these let hosts `instanceof`-check to map failures to specific HTTP statuses.)
  - The `failed` result variant is `{ status: 'failed'; reason: string; code?: string; retryable?: boolean; errorCode?: string; detail?: string }`. `code`/`retryable`/`errorCode` carry the typed classification when the failure came from a `PreviewOrgError` (absent for generic failures). `detail?` is an optional diagnostic detail chain lifted from that typed error's `cause` — its `stack`, falling back to its `message` — present **only** when the `PreviewOrgError` carried a `cause`, and absent otherwise (generic errors and typed errors with no cause). It is diagnostic detail (never a raw top-level JS stack); hosts render it in an optional collapsible section.
- The seven built-in metadata plugins and `getAllPlugins()`.

The runtime classes (`OrgManager`, `PreviewOrchestrator`, the steps, `OrgUtilsImpl`, `createOrg`, `PluginManager`) are intentionally not part of the public surface — hosts only need the `PreviewEngine` constructor and the interfaces above.
