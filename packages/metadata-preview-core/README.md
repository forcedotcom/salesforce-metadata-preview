# @salesforce/metadata-preview-core

Host-agnostic SDK and runtime for Salesforce metadata preview workflows. Hosts (VS Code, server-side, etc.) implement a small set of interfaces (`IPreviewStorage`, `IProjectFiles`, `getSourceConnection`) and call the engine to drive end-to-end preview pipelines.

The package exposes:

- `PreviewEngine` — the high-level facade hosts construct.
- The host-implemented contracts: `IPreviewStorage`, `IProjectFiles`, `ILogger`, `IUIService`, `PreviewContext`, `PreviewOrgRecord`.
  - `IUIService` carries an **optional** `reportStage?(stage: { index: number; total: number; label: string })`. The engine emits it via optional chaining as each real pipeline stage fires (org create/reuse, conditional deploy, conditional perms, and the final "Grabbing the metadata URL..."), so a host can render a "Stage `index` of `total`" indicator. `total` is **dynamic / per-invocation** — a warm org that skips deploy/perms reports a smaller total than a cold first preview (M ranges 2–4). Hosts that don't render structured progress may omit `reportStage` entirely; this is a non-breaking, additive addition and such hosts simply keep seeing the `withProgress` toasts.
  - `IUIService` also carries an **optional** `rendersPreviewFailures?: boolean`. When `true`, the host renders preview progress and failures in its own surface (e.g. VS Code's in-panel stepper + error state), so (a) **core suppresses its failure toasts** — the single `showError` it would otherwise emit for a pipeline failure — and (b) the host's own `withProgress` implementation suppresses its notification chrome (it still runs the task; it just doesn't show a spinner). Absent/false → core toasts the failure and the host shows progress spinners (today's behavior; this keeps web/server hosts from going dark). **Failure-surfacing contract:** core surfaces a pipeline failure exactly **once**, and only when the host does **not** advertise `rendersPreviewFailures`; the `no-plugin` message is un-gated and always surfaced (it has no in-panel equivalent). This is a non-breaking, additive addition.
- The plugin-author surface: `PreviewPlugin`, `PluginMetadata`, `PluginOrgContext`, `SObjectRecord`, `SalesforceError` / `isSalesforceError`. (Plugins log via `orgContext.logger` — the engine-supplied, per-plugin-tagged `ILogger` on `PluginOrgContext`.)
- The typed preview-org error hierarchy and helpers: `PreviewOrgError` (abstract base), `PreviewOrgIneligibleError`, `PreviewOrgTemporarilyUnavailableError`, `PreviewOrgCreationFailedError`, `PreviewOrgExpiredError`, the guards `isPreviewOrgError` / `isRetryablePreviewOrgError`, and the constants `PREVIEW_TEMPORARILY_UNAVAILABLE_CODE`, `PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE`, `PREVIEW_ELIGIBILITY_MESSAGES`. (`preview()` itself returns `{ status: 'failed', reason }`; these let hosts `instanceof`-check to map failures to specific HTTP statuses.)
  - The `failed` result variant is `{ status: 'failed'; reason: string; code?: string; retryable?: boolean; errorCode?: string; detail?: string }`. `reason` is **always human-usable** — for a failure whose captured error is not an `Error` instance (e.g. the raw deploy-response object) the engine prefers the failing step's message over `String(error)`, so `reason` never degrades to `"[object Object]"` or leaks an internal sentinel. `code`/`retryable`/`errorCode` carry the typed classification when the failure came from a `PreviewOrgError` (absent for generic failures). `detail?` is an optional diagnostic detail chain lifted from that typed error's `cause` — its `stack`, falling back to its `message` — present **only** when the `PreviewOrgError` carried a `cause`, and absent otherwise (generic errors and typed errors with no cause). It is diagnostic detail (never a raw top-level JS stack); hosts render it in an optional collapsible section.
- The seven file-backed built-in metadata plugins, a home plugin (`salesforce.home`, empty `filePatterns` so it never
  matches a file — selected only by the engine's no-file branch), and `getAllPlugins()`.

`PreviewEngine.preview({ filePath })` takes an **optional** `filePath` (`{ filePath?: string }`). When present, the
engine resolves the file-backed plugin (returning `{ status: 'no-plugin' }` when none matches). When **omitted** (a
no-file invocation), the engine selects the home plugin explicitly and runs the same provision→frontdoor path, opening
the org's home page (`/lightning/page/home`). Widening a required parameter to optional is non-breaking for callers
that always pass `filePath`.

`PreviewEngine.hasValidPreviewOrg(): Promise<boolean>` answers whether a non-expired preview org already exists for the
current source org + project **without a network round-trip** (expiry-only). It reuses the cheap reuse pre-filter but
deliberately stops before the authoritative Tooling liveness probe — a rare, self-healing false positive (record fresh
by the clock, token rotated server-side) is corrected transparently on the actual open path (`preview()`). Callers use
it to seed preview-org UI as "openable" cheaply; it sits alongside `markDirty()` and `deleteAll()`.

The runtime classes (`OrgManager`, `PreviewOrchestrator`, the steps, `OrgUtilsImpl`, `createOrg`, `PluginManager`) are intentionally not part of the public surface — hosts only need the `PreviewEngine` constructor and the interfaces above. `OrgManager` now exposes `hasValidPreviewOrg()` as a network-free query backing the engine method above.
