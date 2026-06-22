# @salesforce/metadata-preview-core

Host-agnostic SDK and runtime for Salesforce metadata preview workflows. Hosts (VS Code, server-side, etc.) implement a small set of interfaces (`IPreviewStorage`, `IProjectFiles`, `getSourceConnection`) and call the engine to drive end-to-end preview pipelines.

The package exposes:

- `PreviewEngine` — the high-level facade hosts construct.
- The host-implemented contracts: `IPreviewStorage`, `IProjectFiles`, `ILogger`, `IUIService`, `PreviewContext`, `PreviewOrgRecord`.
- The plugin-author surface: `PreviewPlugin`, `PluginMetadata`, `PluginOrgContext`, `SObjectRecord`, `SalesforceError` / `isSalesforceError`. (Plugins log via `orgContext.logger` — the engine-supplied, per-plugin-tagged `ILogger` on `PluginOrgContext`.)
- The typed preview-org error hierarchy and helpers: `PreviewOrgError` (abstract base), `PreviewOrgIneligibleError`, `PreviewOrgTemporarilyUnavailableError`, `PreviewOrgCreationFailedError`, `PreviewOrgExpiredError`, the guards `isPreviewOrgError` / `isRetryablePreviewOrgError`, and the constants `PREVIEW_TEMPORARILY_UNAVAILABLE_CODE`, `PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE`, `PREVIEW_ELIGIBILITY_MESSAGES`. (`preview()` itself returns `{ status: 'failed', reason }`; these let hosts `instanceof`-check to map failures to specific HTTP statuses.)
- The seven built-in metadata plugins and `getAllPlugins()`.

The runtime classes (`OrgManager`, `PreviewOrchestrator`, the steps, `OrgUtilsImpl`, `createOrg`, `PluginManager`) are intentionally not part of the public surface — hosts only need the `PreviewEngine` constructor and the interfaces above.
