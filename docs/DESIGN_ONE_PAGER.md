# Salesforce Metadata Preview — Design One Pager

## TL;DR

We collapsed four packages into two and reorganized the codebase around a host-agnostic core. The core (`@salesforce/metadata-preview-core`) owns SDK contracts, runtime logic, and built-in plugins. Hosts (today: VS Code) provide a thin adapter that implements platform abstractions and wires the runtime into their environment. Plugins (also framework-owned) program against a deliberately narrow contract (`PluginOrgContext`) so plugin code stays decoupled from org internals.

## Why we changed the design

The previous layout split logic across `salesforcedx-preview-core`, `salesforcedx-preview-org-utils`, `salesforcedx-metadata-preview-plugins`, and the VS Code extension. Boundaries were unclear: org-management code reached into VS Code, plugins reached into the raw `Org`/`Connection`, and host concerns leaked into the runtime. The redesign establishes:

1. A clean SDK boundary the runtime and plugins both depend on.
2. A host adapter pattern so the same core can run in VS Code today and App Studio (or another IDE) tomorrow.
3. A narrow plugin contract that keeps plugin code from coupling to org internals or host services.

## Package layout

```
packages/
├── metadata-preview-core/                    @salesforce/metadata-preview-core
│   └── src/
│       ├── sdk/        — contracts only (no logic)
│       ├── runtime/    — orchestrator, plugin manager, org manager
│       └── plugins/    — built-in metadata plugins
└── salesforcedx-vscode-metadata-preview/     VS Code host adapter
    └── src/
        ├── platform/   — VSCode* implementations of SDK interfaces
        ├── commands/   — extension command wiring
        └── watchers/   — file-system watchers
```

The previous `salesforcedx-preview-org-utils` and `salesforcedx-metadata-preview-plugins` packages were folded into [packages/metadata-preview-core/src/runtime/](../packages/metadata-preview-core/src/runtime/) and [packages/metadata-preview-core/src/plugins/](../packages/metadata-preview-core/src/plugins/) respectively.

## Layer 1 — `sdk/` (contracts)

Pure interfaces and types. No business logic. Both the runtime and plugin authors program against this layer.

**Plugin contracts** — [src/sdk/plugins/](../packages/metadata-preview-core/src/sdk/plugins/)

- `PreviewPlugin` — what every metadata plugin implements
- `PluginMetadata` — id, name, file patterns, capability flags

**Platform abstractions** — [src/sdk/platform/](../packages/metadata-preview-core/src/sdk/platform/)

- `IPlatformContext` — single entry point bundling all host services
- `IFileSystem`, `ILogger`, `ITelemetry`
- `IPreviewOrgStore` — preview-org metadata persistence
- `ISourceOrgResolver` — returns a `SourceOrgInfo { username, orgId }` for the current workspace. Hosts that need a live `Org` hydrate it themselves before calling into the runtime; the SDK never carries `@salesforce/core` types
- `PreviewOrgExpiredError` — typed signal hosts can render

**UI** — [UIService](../packages/metadata-preview-core/src/sdk/ui/UIService.ts): `showError | showWarning | showInfo | withProgress`.

**Org access** — [src/sdk/utils/orgUtils.ts](../packages/metadata-preview-core/src/sdk/utils/orgUtils.ts)

- `PluginOrgContext` (passed to plugins) — `querySingleRecord` only
- `OrgUtils` extends it with `getFrontdoorUrl` for the orchestrator. No `@salesforce/core` types appear in the SDK.

## Layer 2 — `runtime/` (engine)

The path from "user clicked Preview" to "browser is on the right org page."

- **`PluginManager`** — loads built-in plugins, indexes by id, resolves the right plugin for an active file via glob match + priority tiebreaker. [pluginManager.ts](../packages/metadata-preview-core/src/runtime/pluginManager/pluginManager.ts)
- **`PreviewOrchestrator`** — runs a registered pipeline of `SetupStepStrategy` instances; stops on first failure. [previewOrchestrator.ts](../packages/metadata-preview-core/src/runtime/orchestrator/previewOrchestrator.ts)
- **Default steps** —
  1. `GetOrCreateOrgStep` — find or provision a preview org
  2. `DeployMetadataStep` — push project metadata (cached)
  3. `AssignPermissionsStep` — assign permsets when the plugin requires it (cached)
- **`OrgManager`** — owns the preview-org lifecycle: reuse vs create, retry with backoff on load, mark dirty on local change, delete on demand. Talks only to `IPreviewOrgStore` and `ISourceOrgResolver`. [orgManager.ts](../packages/metadata-preview-core/src/runtime/orgManager/orgManager.ts)
- **`createOrg`** — calls `PreviewOrgInfo` Tooling API, polls until ready, persists the result.
- **`OrgUtilsImpl`** — runtime-only impl of `OrgUtils`; constructed by the orchestrator and returned from `setupPreviewOrg`. The host hands a `PluginOrgContext` view of it to plugins.

The runtime never imports `vscode` or touches `fs`/`path` for host concerns — every external touchpoint goes through an SDK interface.

## Layer 3 — `plugins/` (built-ins)

Concrete `PreviewPlugin` implementations shipped with the core:

| Plugin                  | File pattern                  |
| ----------------------- | ----------------------------- |
| `CustomAppMetadata`     | `**/*.app-meta.xml`           |
| `FlowMetadata`          | `**/*.flow-meta.xml`          |
| `FlexiPageMetadata`     | `**/*.flexipage-meta.xml`     |
| `CustomObjectMetadata`  | `**/*.object-meta.xml`        |
| `ApexClassMetadata`     | `**/*.cls`                    |
| `AgentMetadata`         | `**/*.bot-meta.xml`           |
| `PermissionSetMetadata` | `**/*.permissionset-meta.xml` |

Each implements `getMetadataUIURL(orgContext, filePath)` and returns a relative path; the framework composes the frontdoor URL.

## Host adapter — VS Code

The extension's job is small: implement the SDK interfaces, wire them into a `VSCodePlatformContext`, then start the runtime.

- [VSCodePlatformContext.ts](../packages/salesforcedx-vscode-metadata-preview/src/platform/VSCodePlatformContext.ts) — bundles file system, logger, telemetry, UI, preview-org store, source-org resolver
- [VSCodeFileSystem.ts](../packages/salesforcedx-vscode-metadata-preview/src/platform/VSCodeFileSystem.ts) — `IFileSystem` over Node `fs`
- [VSCodeLogger.ts](../packages/salesforcedx-vscode-metadata-preview/src/platform/VSCodeLogger.ts) — `ILogger` over a VS Code `OutputChannel`
- [VSCodePreviewOrgStore.ts](../packages/salesforcedx-vscode-metadata-preview/src/platform/VSCodePreviewOrgStore.ts) — JSON-on-disk persistence under `~/.sfdx`
- [VSCodeSourceOrgResolver.ts](../packages/salesforcedx-vscode-metadata-preview/src/platform/VSCodeSourceOrgResolver.ts) — resolves the workspace's default org via `@salesforce/core`, returns SDK-shaped `SourceOrgInfo`
- [VSCodeUIService.ts](../packages/salesforcedx-vscode-metadata-preview/src/ui/VSCodeUIService.ts) — `UIService` over `vscode.window`

Activation flow ([extension.ts](../packages/salesforcedx-vscode-metadata-preview/src/extension.ts)):

1. Build `VSCodePlatformContext`.
2. Construct `PluginManager`, call `loadPlugins()`.
3. Construct `OrgManager` with the platform context.
4. Register file watchers (mark org dirty on change).
5. Register the `sf.metadata.preview` command. On invocation, the command resolves the workspace's `SourceOrgInfo`, hydrates an `Org` once via `Org.create({ aliasOrUsername })`, and hands that live `Org` to a per-invocation `PreviewOrchestrator`.

## Plugin contract surface

Plugins are framework-owned code, so this isn't a trust boundary — it's a deliberately small API that keeps plugin code decoupled from org internals and host services. The shape is enforced by the type system:

- Plugins receive `PluginOrgContext` (just `querySingleRecord`), not the full `OrgUtils`.
- Plugins never see `Connection`, `Org`, access tokens, or `getFrontdoorUrl`. The runtime composes the frontdoor URL from the relative path the plugin returns.
- Plugins don't open browser windows; the host opens the composed URL in the VS Code embedded browser.
- File-system access goes through `IFileSystem`, which the host implements.

Holding plugins to this surface keeps churn local: changing how the runtime authenticates, deploys, or opens URLs doesn't ripple into every plugin.

## Caching and lifecycle

Preview-org metadata persists between sessions in `IPreviewOrgStore`. `OrgManager` reuses an existing preview org for a given source org, retries with exponential backoff on transient load failures (3 attempts, 1s/2s/4s capped), and falls back to creating a new one if the stored record is unusable. `DeployMetadataStep` and `AssignPermissionsStep` short-circuit on the cached `isDeploymentDone` / `isPermsetAssignmentDone` flags; file changes flip `isDirty` and force redeployment on next preview.

## Design properties

- **Host-agnostic core** — no `vscode`, no Node-specific paths, no disk access in `runtime/` or `plugins/`. The runtime never resolves CLI auth state — hosts hydrate the source `Org` and pass it in.
- **SDK has no CLI-core types** — `sdk/` does not import `@salesforce/core`; only `runtime/` does. Hosts can satisfy SDK contracts without pulling in the CLI core type tree.
- **Single host entry point** — `IPlatformContext` is the one thing a new host has to construct.
- **Pluggable pipeline** — `SetupStepRegistry` accepts new steps without changing the orchestrator.
- **Narrow plugin contract** — plugins compile against `PluginOrgContext`, never the runtime-only `OrgUtils`.
- **Small extension surface** — VS Code adapter is ~7 files in [src/platform/](../packages/salesforcedx-vscode-metadata-preview/src/platform/) plus the command and watcher wiring.
