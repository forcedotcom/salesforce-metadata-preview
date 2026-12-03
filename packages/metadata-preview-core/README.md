# @salesforce/metadata-preview-core

Host-agnostic SDK and runtime for Salesforce metadata preview workflows. Hosts (VS Code, server-side, etc.) implement a small set of interfaces (`IPreviewStorage`, `IProjectFiles`, `getSourceConnection`) and call the engine to drive end-to-end preview pipelines.

The package exposes:

- `PreviewEngine` — the high-level facade hosts construct.
- The host-implemented contracts: `IPreviewStorage`, `IProjectFiles`, `ILogger`, `IUIService`, `PreviewContext`, `PreviewOrgRecord`. `SeedDataOptions` (the `seedData` option of `preview()` and `deploy()`: `enabled` and `maxObjects` only) is exported as a type.
  - `IProjectFiles` also has **optional** `readFile?`, `writeFile?`, `deleteFile?` (plan files only), `statPath?`, `realPath?` and `getProjectRoot?()`, used for the seed plan files. `seedPlanDir?: string` is the plan folder name; the host owns it and the SDK has no default. Without a valid `seedPlanDir` or `getProjectRoot`, the SDK writes no plan files. The VS Code host sets `.seed-plan`, which has its own `.gitignore` (`*`) so plans are not committed. The seed step seeds only the default locale (en_US).
  - `IUIService` carries an **optional** `reportStage?(stage: { index: number; total: number; label: string })`. The engine emits it via optional chaining as each real pipeline stage fires (org create/reuse, conditional deploy, conditional perms, and the final "Finishing up and logging you in"), so a host can render a "Stage `index` of `total`" indicator. `total` is **dynamic / per-invocation** — a warm org that skips deploy/perms reports a smaller total than a cold first preview (M ranges 2–4). Hosts that don't render structured progress may omit `reportStage` entirely; this is a non-breaking, additive addition and such hosts simply keep seeing the `withProgress` toasts.
  - `PreviewContext` carries an **optional** `telemetry?: ITelemetry` sink (with `ITelemetrySpan`). Hosts implement it to receive the core pipeline's low-cardinality events; the engine defaults to the bundled `NoOpTelemetry` when a host provides none, so it is a non-breaking, additive addition. Contract: **every method is best-effort and MUST NOT throw** (a telemetry bug can never break a preview). The core-emitted events are **non-PII by construction** — `preview.setupStep` (a fixed step-name + status enum and a `durationMs`, one per executed setup step) and `preview.deployScale` (a coarse, non-fingerprinting component-count bucket for the deploy). These events carry no file names, paths, usernames, emails, or content. They do carry the non-personal 18-char `sourceOrgId` / `orgId` for support triage. They never route through a sanitizer. `CoreTelemetryEvent`, `bucketComponentScale`, `NoOpTelemetry`, and the `ITelemetry` / `ITelemetrySpan` types are exported for hosts.
  - `IUIService` also carries an **optional** `rendersPreviewFailures?: boolean`. When `true`, the host renders preview progress and failures in its own surface (e.g. VS Code's in-panel stepper + error state), so (a) **core suppresses its failure toasts** — the single `showError` it would otherwise emit for a pipeline failure — and (b) the host's own `withProgress` implementation suppresses its notification chrome (it still runs the task; it just doesn't show a spinner). Absent/false → core toasts the failure and the host shows progress spinners (today's behavior; this keeps web/server hosts from going dark). **Failure-surfacing contract:** core surfaces a pipeline failure exactly **once**, and only when the host does **not** advertise `rendersPreviewFailures`; the `no-plugin` message is un-gated and always surfaced (it has no in-panel equivalent). This is a non-breaking, additive addition.
- The plugin-author surface: `PreviewPlugin`, `PluginMetadata`, `PluginOrgContext`, `SObjectRecord`, `SalesforceError` / `isSalesforceError`. (Plugins log via `orgContext.logger` — the engine-supplied, per-plugin-tagged `ILogger` on `PluginOrgContext`.)
- The typed preview-org error hierarchy and helpers: `PreviewOrgError` (abstract base), `PreviewOrgIneligibleError`, `PreviewOrgTemporarilyUnavailableError`, `PreviewOrgCreationFailedError`, `PreviewOrgExpiredError`, the guards `isPreviewOrgError` / `isRetryablePreviewOrgError`, and the constants `PREVIEW_TEMPORARILY_UNAVAILABLE_CODE`, `PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE`, `PREVIEW_ELIGIBILITY_MESSAGES`. (`preview()` itself returns `{ status: 'failed', reason }`; these let hosts `instanceof`-check to map failures to specific HTTP statuses.)
  - The `failed` result variant is `{ status: 'failed'; reason: string; code?: string; retryable?: boolean; errorCode?: string; detail?: string[]; fixable?: boolean }`. `reason` is **always human-usable** — for a failure whose captured error is not an `Error` instance (e.g. the raw deploy-response object) the engine prefers the failing step's message over `String(error)`, so `reason` never degrades to `"[object Object]"` or leaks an internal sentinel. `code`/`retryable`/`errorCode` carry the typed classification when the failure came from a `PreviewOrgError` (absent for generic failures). `detail?` is an optional diagnostic detail chain: for a `PreviewOrgError` it is lifted from the error's `cause` (its `stack`, falling back to its `message`) present **only** when the error carried a `cause`; for a deploy-stage failure it is the formatted component-failure list. It is diagnostic detail (never a raw top-level JS stack, never `"[object Object]"`); hosts render it in an optional collapsible section. `fixable?`, when `true`, marks the failure as a **user-code error an agent can repair by editing source** (deploy component failures) — as opposed to a preview-org lifecycle failure (expiry, ineligibility, transient unavailability) or infrastructure failure, which leave it undefined. Hosts gate an agent-remediation affordance on this flag, **not** on `detail` presence (lifecycle failures also carry `detail`).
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

## Seed data: step overview

`SeedDataStep` runs last in setup, after deploy and permission sets. It is best-effort and never fails the preview.

1. Scan project source for objects and fields in use (see below).
2. Describe those objects in the preview org, then plan insert order, parents first.
3. Generate sample records and insert them in chunks, wiring lookups.
4. Write `.seed-plan/<Object>.json` for each inserted object, through `IProjectFiles`.

- The step stops after 5 minutes. A stopped run is reported as failed, with the rows inserted so far.
- Result data: `outcome` (`succeeded`, `partial`, `failed`, `skipped`) plus `inserted`, `succeeded`, `failed`.
- A failed row does not stop the run. An org-wide limit (storage or API requests) stops the remaining writes; objects not yet written come back `skipped`.
- Plan files list the records the step created, so a later run can reuse them. They live in `<projectRoot>/.seed-plan/`. The SDK writes only there, and never deletes org records.
- A plan the step cannot trust (no org id, invalid JSON) is ignored and replaced on the next write. Plan ids are only format-checked: a record deleted in the org later is not detected.
- An update of a kept record sends only the generated field values, not its record type or lookups.
- On the next preview the step reads each object's plan. Same org and same schema: the kept records are reused and nothing is inserted. Schema changed: the kept records are updated by id. Another org or no usable plan: new records are inserted. An interrupted run is finished on the next preview.
- Only one preview seeds a project at a time. A second one is skipped with "Another preview is seeding this project". The host's `writeFile` must honor `{ exclusive: true }`, and `deleteFile` is needed to clear a stale lock.
- Plan files of objects the project no longer uses are deleted (needs `listFiles` and `deleteFile`). The rows stay in the org.
- A describe that fails with a transient error is retried once. If every describe failed, the step reports `failed`. A skipped object makes an otherwise clean run `partial`.
- A failure that names customer code (a trigger or flow) skips the other objects that share it.
- Step messages and skip reasons are English only. Cancelling a seed from the host is not supported; only the 5 minute step timeout stops it.
- Plan files need `getProjectRoot`, `writeFile`, `statPath` and `realPath`. If any is missing, no plan files are written.

## Seed data: scan and describe

- After a deploy, the seed step finds the objects and fields the project uses (from source only), then describes them in the preview org.
- Object and field API names are case-insensitive; the step treats them that way.
- `fieldsInUse` narrows the fields of standard objects and of custom objects the project does not define. Required and identity fields are always kept. Objects the project defines keep every described field.
- A required lookup pulls its target object in, even past `maxObjects`. If the target cannot be seeded, the object is dropped and reported as skipped.
- A host turns seeding off with `preview({ seedData: { enabled: false } })` or `deploy({ filePath, seedData: { enabled: false } })`. `maxObjects` must be a whole number (default 200); 0 or less seeds nothing. The most-used objects are kept first.
- Setup and system objects, custom settings, and objects with a `__` suffix other than `__c` are never seeded.
- Apex test classes add no objects or fields. Dynamic SOQL/SOSL is read like static queries.
- Big projects: the scan reads at most 50,000 files and stops at a time budget. `ProjectUsage.truncated` is true when it was cut short.
- Security metadata (Profile, PermissionSet, MutingPermissionSet) never adds a seed target. It only adds field permissions for objects found elsewhere.

### Host contract

Optional `IProjectFiles` members the seed scan uses. Without them the scan finds nothing and seeding does nothing (it is best-effort).

- `listFiles?(roots, limit?)`: all file paths (recursive, files only) under the roots. Skip `node_modules`, `.git`, `.sfdx`, `.sf`, `staticresources` and `*.min.js`, stay inside the roots, and guard against symlink loops. Stop at `limit` in a stable order.
- `isPathInside?(root, file)`: the host's path rule (separators, drive letters, case). The core has no OS logic of its own. Without it, no plan files are written and the scan finds nothing.
- `readFile?`, `statPath?`, `realPath?`: read files inside the scanned roots. Large files are skipped.

## License

Apache-2.0
