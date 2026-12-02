# @salesforce/metadata-preview-core

Host-agnostic SDK and runtime for Salesforce metadata preview workflows. Hosts (VS Code, server-side, etc.) implement a small set of interfaces (`IPreviewStorage`, `IProjectFiles`, `getSourceConnection`) and call the engine to drive end-to-end preview pipelines.

The package exposes:

- `PreviewEngine` — the high-level facade hosts construct.
- The host-implemented contracts: `IPreviewStorage`, `IProjectFiles`, `ILogger`, `IUIService`, `PreviewContext`, `PreviewOrgRecord`. `SeedDataConfig` (the `seedData` option of `preview()`) is exported as a type.
  - `IProjectFiles` also has **optional** `readFile?`, `writeFile?`, `deleteFile?` (plan files only), `statPath?` and `realPath?` (used by the seed-plan files; the SDK skips the write when they are absent) and `getProjectRoot?(): Promise<string | undefined>`. The host defines the project root in one place (the VS Code host: the first workspace folder, where `sfdx-project.json` is read; never above the workspace). The SDK places `.seed-plan/` in it. The seed step currently seeds only the default locale (en_US); locale support is a planned goal, to be picked up later, and `SeedDataStepDeps.localeProvider` is plumbing for it. Without the hook, or if it returns nothing, the SDK writes no plan files and logs a warning. `.seed-plan/` has its own `.gitignore` (`*`), so plans are not committed. The writer creates it exclusively (`writeFile(..., { exclusive: true })`) on every plan write when it is missing; an existing file is never overwritten.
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
2. Describe those objects in the preview org, then plan insert order parents first.
3. Generate records (`RECORDS_PER_OBJECT` per object) and insert them in chunks, wiring lookups.
4. Write `.seed-plan/<Object>.json` for each inserted object, through `IProjectFiles` and the host project root.

- The step times out after 5 minutes. The timeout aborts a per-run signal, which is checked between phases, objects and chunks. A stopped run is left half done and reported as failed.
- Result data: `outcome` (`succeeded`, `partial`, `failed`, `skipped`) plus `inserted`, `succeeded`, `failed`.
- Case 1 (same org, same fingerprint, plan not `inProgress`) trusts the stored ids and the plan as it is. It never tops up, so a row that failed for another reason is not retried on every preview. It never checks ids against the org, so a record deleted afterwards gives a bad lookup and is not re-created. A completed plan with no records counts as no usable plan (case 3).
- Case 4 updates every stored row by id, also when the plan holds more than `RECORDS_PER_OBJECT` rows, so no old row keeps stale values. The new fingerprint is written only when all of them succeeded; a failure on any row, beyond the sixth too, keeps the old fingerprint.
- Deferred lookups (optional lookups that close a cycle) are set in a second pass on all rows of the object: kept rows from earlier runs as well as new ones, by update-by-id (writes only, no org reads). The plan's `deferredReferences` lists the lookups still to set: all of them when the rows are written, then only the ones that did not fully link (the list is removed when all did). A plan with a non-empty list makes the next case 1 run link the kept rows again instead of skipping, so a failed link is retried. A file without the field (older plans) counts as nothing pending. A kept row that was deleted in the org makes its link update fail each run (case 1 does not check ids).
- One org per plan file: the plan file belongs to one org at a time (per project). Switching to another org replaces it. Returning to an older org that still exists adds a new set of rows there.
- Case 4 (same org, new fingerprint) writes the new fingerprint only when every row succeeded. After a partial failure the plan keeps the old fingerprint, so the next run retries.
- Plan first, insert second. For an object whose write inserts rows (cases 2, 3, 4b), a pending plan (org id, `inProgress: true`, no fingerprint, no records) is written before the insert. If that write fails, the object is skipped with `plan-not-writable` and nothing is inserted. After the insert, the plan is written with the records that went in. The new fingerprint is added, and `inProgress` removed, in the same write, only when every row succeeded. So a plan with records and no `inProgress` means the object was fully written. After a failed row the plan keeps the records and `inProgress: true`, with no fingerprint (case 4 keeps the old fingerprint and sets no flag; case 1 inserts nothing).
- A same-org plan with `inProgress: true` is a partial or interrupted run. Its stored records are already in the org. This is a resume, and the only top-up: the next run adds just enough rows to reach `RECORDS_PER_OBJECT` in total (6 minus the stored ones), with no fingerprint check and no full regeneration. A resumed object that fails again keeps the flag and is retried on the next run. The final write then adds the fingerprint and clears the flag. If all rows are already there, the plan is just finished. An `inProgress` plan from another org is ignored (case 3): its records are never reused as case 2 saved values. A case 2 run that failed part way is resumed with generated rows, not the remaining saved values. A file without the field (older plans) behaves as before.
- A failed final plan write is retried once after the writer returns (also after an abort or timeout). If it still fails, the result lists the object in `planWriteFailed` and the outcome is `partial`. Crash window: a crash between inserting an object's rows and its plan write can still lose those ids. The plan then still holds only the earlier records (or the empty pending marker), so the next run may add duplicate rows. The project lock (next bullet) only stops two previews from seeding the same project at once; it does not recover ids lost in a crash.
- Project lock (concurrency only). Before the step reads any plan or writes anything, it creates `.seed-plan/.seed-lock.json` with an exclusive `writeFile` (content `{ "startedAt": <ms> }`; a dot name is never an object plan file, and the host's `deleteFile` accepts it). A lock younger than the step timeout (5 minutes) means another preview is seeding: this run is `skipped` with the message "Another preview is seeding this project". An older or unreadable lock is deleted and taken. The lock is released in a `finally` (success, failure, abort and timeout; after a timeout the release waits until the run has stopped), after the late plan write retry. A host without `writeFile`, `readFile`, `deleteFile` or `statPath`, or no project root: no lock, seeding runs as before. The host must honor `exclusive`.
- Without a project root or a host that can write plan files, no plan is written. The result message says so, and the rows may be duplicated next run.
- A describe that fails with a transient error is retried once per wave after `DESCRIBE_RETRY_DELAY_MS` (5 s; the wait ends at once on abort). Not-found and invalid-type errors are not retried: the object is skipped and reported. A whole wave failing twice, or a session or auth error, stops describing; the objects not reached are reported as skipped with the error. The record type picklist calls (`layouts()`) use the same retry and stop.
- If every describe failed, the step reports `failed` with the describe error. An object skipped for an error (describe unavailable, shared failure) makes an otherwise clean run `partial`.
- Localization is not supported today. Message parsing for shared failures reads English text, and step messages, skip reasons and hints are English only. A shared failure whose message names no component (another language or an unknown format) degrades to a fallback: when the status code says trigger (`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY`) or flow (`CANNOT_EXECUTE_FLOW_TRIGGER`), every pending object that shares a scanned trigger (or flow) with the failed object is skipped, with an `(assumed: ...)` reason. This may skip more than needed. The failed object is never skipped. A name that is read but not found in the project skips nothing.
- Per-row errors are counted as failed rows and do not stop the run. A rejected restricted picklist value is retried with new values (`MAX_PICKLIST_RETRIES`).
- Circuit breaker: `STORAGE_LIMIT_EXCEEDED`, `REQUEST_LIMIT_EXCEEDED` or `TOTAL_REQUESTS_LIMIT_EXCEEDED` (in a result or a thrown error) stops all remaining writes and retries. Objects not yet written come back `skipped` and their rows count as failed.
- Seed plan files live in `<projectRoot>/.seed-plan/`:
  - The folder gets a `.gitignore` (`*`) on every plan write when it is missing. The create is exclusive, so an existing file is never overwritten and a lost race is fine. If it cannot be written, the plan is not written.
  - Object names must be plain API names. The target must sit directly in `.seed-plan/`. `.seed-plan` and the target are never symlinks, and the real path stays under the real project root.
  - An existing target is replaced only if it parses as JSON and carries the plan tag.
  - Writes for one project run one at a time.
  - A plan with an invalid org id is corrupted. The reader ignores it. The next write deletes it first (through the optional `deleteFile`, only for a plan file), then writes the new plan from scratch, so a failed write leaves no stale plan. A host without `deleteFile` just overwrites it. A record with an invalid id is dropped from a plan (one warning with the count); the rest is kept. Rows created earlier stay in the org, because the step never deletes records, so regenerating can leave duplicates.
  - Case 2 re-inserts the saved values as they are, without checking them against the current schema. A plan file edited by hand is used as is.
  - Plan ids are only format-checked. There is no existence check and no org read. A record deleted in the org later is not detected, so a lookup to it or an update by id can fail and the row is reported as failed.
  - Needs `getProjectRoot`, `writeFile`, `statPath` and `realPath`. If any is missing, no plan files are written.
  - The fingerprint treats `string`, `combobox` and `encryptedstring` as one `string` kind on purpose. The generator makes the same data for them, so a change between them does not trigger a re-seed.

## Seed data: object and field name casing

Salesforce object and field API names are case-insensitive. The seed-data step lowercases all names internally, so `FROM account` in Apex and `referenceTo: ['Account']` in a describe resolve to the same object.

There is no local fallback: seeding runs after a successful deploy, so describe is the source of truth. `fieldsInUse` narrows the fields of standard objects and of custom objects the project does not define (required and identity fields are always kept). Objects the project defines keep every described field. A kept dependent picklist also keeps its controller field, so its values stay valid.

Lowercased structures:

- `ProjectUsage`: `customObjects`, `standardObjects`, `definedObjects`, and the keys of `fieldsInUse` (field names too).
- `BLOCKED_STANDARD_OBJECTS`; `seedObjectKind` compares case-insensitively.
- `buildSeedObjects`: describe queue, `tried`, `seedSet`, required-parent targets.
- `SeedObject.name`, `SeedReference.target` and planner node keys (`planSeedOrder`).

Describe, insert and SOQL accept any case. Field names of described objects keep describe casing.

## Seed data: required lookups and describe budget

- A required lookup pulls its target into the seed set (describe + include), even past `maxObjects`, transitively and cycle-safe. If it cannot (target not createable, describe failed, setup object such as User/Group, cycle), the object is dropped, dependents cascade, and all are listed in `plan.dropped`. Dropped objects must be reported as failed by the writer.
- Polymorphic lookups use one rule (`lookupTarget`): first target already in the set, else first seedable target, else `referenceTo[0]`.
- Seeding can be turned off by a host with `preview({ seedData: { enabled: false } })`.
- The object cap keeps the most-used objects (use counts from the scan, name breaks ties). Required parents are exempt from the cap, up to a ceiling of 50.
- The seed step result data carries an `outcome` plus `succeeded` and `failed` counters.
- Describes are budgeted at `DESCRIBE_BUDGET_FACTOR` (3) x `maxObjects`. Every attempted describe counts, including failed and non-createable ones. At the limit describing stops with one warning. Pulled required parents count toward the budget, not the `maxObjects` cap (they are exempt from it).
- After the describe loop, a required polymorphic lookup whose chosen target was never described is retried once against its other `referenceTo` candidates, so the child is not dropped needlessly.
- `buildSeedObjects` and `scanProjectUsage` take an optional `AbortSignal`. The scan stops before reading, and describing stops between waves; what is done so far is returned. A scan looks at most `MAX_SCAN_FILES` (50,000) files and components, with a logged warning.
- Scan memory: each component is read, extracted and dropped. Only paths used by several components (a CustomObject file and its fields) stay cached. Results are applied in component order, so they do not depend on read timing.
- `maxObjects <= 0` seeds nothing and logs no cap warning, and an abort logs no cap warning.
- Apex test classes (`@IsTest` at class or method level, any case, or `testMethod`) add no objects or fields to usage.
- Apex scan masks first: `//` and block comments are blanked, and so is the content of string literals, except dynamic SOQL/SOSL (arguments of `Database.query` and friends, or text starting with `SELECT`/`FIND`), which is read like static queries. `@IsTest` detection runs on the masked text.
- Apex scan: the closing `]` of a static SOQL query skips quoted strings and balances inner brackets (`:ids[0]`). SOSL `[FIND ... RETURNING Obj(Field), Obj2]` adds the objects and fields. Bracket matching is capped for adversarial input.

### Seed safety rules

- `BLOCKED_STANDARD_OBJECTS` covers setup and system objects: email senders (OrgWideEmailAddress, EmailTemplate, CollaborationGroup, ...), code and metadata (ApexClass, ...), access (Profile, PermissionSet\*, UserRole, ...), territories and sites, folders and content libraries, and platform-owned jobs and logs. Names with `__` that do not end in `__c` (`__mdt`, `__e`, `__b`, `__x`, `__Share`, `__History`, `__Feed`, `__ChangeEvent`, `__Tag`) are always excluded.
- Custom settings are never seeded. Describe sets `customSetting: true`; `buildSeedObjects` skips them (info log). A custom setting that is a required parent counts as absent, so the planner drops its dependents.

### Extractor loading

- Each extractor declares `needs: 'xml' | 'content' | 'bundle' | 'none'`. The scan loads only those paths.
- The extractor is looked up first. Types without one (StaticResource, CustomLabels, docs, images) are never read and never walked.
- One scan-wide read cache keyed by path (shared promises) and one parsed-XML cache. Only paths used by several components stay cached; a parent file shared by many children (Workflow, SharingRules) is read and parsed once, and a malformed file logs once. Other files are dropped after use.
- Reads run with a concurrency of 16.
- If `statPath` exists, files over 1 MiB are skipped with a warning. `statPath` is lstat-style, so a symlink is resolved with `realPath` and its target is sized. Without `realPath` (or if it fails) the linked file is skipped.
- Not done: skipping children of Workflow-like parents. Children still get walked.
- A host without `statPath` and `realPath` gets no file reads (fails closed). The VS Code host provides both.
- An SDR failure skips only the failing directory, not the whole scan.

### Host contract: `listFiles`

`IProjectFiles.listFiles?(roots: string[], limit?: number): Promise<string[]>` is optional. It returns all file paths (recursive, files only) under the roots. When present, the seed scan builds an SDR `VirtualTreeContainer` from it, so virtual workspaces and hosts with their own file system work. When absent (or it rejects), the scan uses SDR's node-fs default. SDR still reads `.forceignore` through node fs. `IProjectFiles.isPathInside?(root, file): boolean` is the host's containment rule (separators, drive letters, case). The seed scan needs it to group listed files by root and to keep reads inside the source roots. When absent, the scan uses SDR's node-fs default and reads no files. Hosts should skip `node_modules` and `.git`, stay inside the roots and guard against symlink loops. The seed scan passes `limit = MAX_SCAN_FILES + 1`: stop walking once `limit` files are collected, in a deterministic order. The VS Code host walks breadth first (roots in the order given, then each level's directories in discovery order, entries of one directory sorted by name), so shallower files win under a cap, except that `objects` folders (with their object folders and `fields`) are walked first so object files survive the cap. Symlinked files are read only when their real target is inside a scanned source root.

The scan passes SDR only the roots that have at least one listed file, and returns an empty usage when none do. `VirtualTreeContainer.fromFilePaths` creates only directories that contain a listed file, and `ComponentSet.fromSource` throws on a root it does not know. An empty root (or one emptied by the 50,000-file cap) would otherwise lose the whole scan.

Security metadata (Profile, PermissionSet, MutingPermissionSet) is deferred: it never adds a seed target. The scan collects its object and field permissions separately and, at the end, merges only the fields for objects other extractors already found. The rest are dropped (logged at debug).

## License

Apache-2.0
