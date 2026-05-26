# @salesforce/metadata-preview-core

Host-agnostic core for the Salesforce Metadata Previewer. Owns SDK contracts, runtime logic, and built-in plugins.

## Structure

This package consolidates three formerly separate packages (`salesforcedx-preview-core`, `salesforcedx-preview-org-utils`, `salesforcedx-metadata-preview-plugins`) into one unified codebase:

- **`src/sdk/`** — contracts only (no logic). What hosts and plugin authors program against.
- **`src/runtime/`** — orchestrator, plugin manager, org manager.
- **`src/plugins/`** — built-in metadata plugins shipped with the core.

## Architecture

### sdk/ — Contracts

Pure interfaces and types. Both the runtime and plugin authors program against this layer.

#### Plugin Contracts ([src/sdk/plugins/](src/sdk/plugins/))

- **`PreviewPlugin`** — what every metadata plugin implements
- **`PluginMetadata`** — id, name, file patterns, capability flags

#### Platform Abstractions ([src/sdk/platform/](src/sdk/platform/))

Interfaces describing everything host-specific the framework needs at runtime:

- **`IPlatformContext`** — single entry point bundling all host services
- **`IFileSystem`**, **`ILogger`**, **`ITelemetry`**
- **`IPreviewOrgStore`** — preview-org metadata persistence
- **`ISourceOrgResolver`** — returns a `SourceOrgInfo { username, orgId }` for the current workspace. Hosts hydrate a live `Org` themselves before calling into the runtime; the SDK never carries `@salesforce/core` types.
- **`PreviewOrgExpiredError`** — typed signal hosts can render

#### UI ([src/sdk/ui/](src/sdk/ui/))

- **`UIService`** — `showError | showWarning | showInfo | withProgress`

#### Org Access ([src/sdk/utils/orgUtils.ts](src/sdk/utils/orgUtils.ts))

- **`PluginOrgContext`** (passed to plugins) — `querySingleRecord` only
- **`OrgUtils`** extends it with `getFrontdoorUrl` for the orchestrator. No `@salesforce/core` types appear in the SDK.

### runtime/ — The Engine

The path from "user clicked Preview" to "browser is on the right org page." The runtime never imports `vscode` or touches `fs`/`path` for host concerns — every external touchpoint goes through an SDK interface.

- **`PluginManager`** — loads built-in plugins, indexes by id, resolves the right plugin for an active file via glob match + priority tiebreaker. ([pluginManager.ts](src/runtime/pluginManager/pluginManager.ts))
- **`PreviewOrchestrator`** — runs a registered pipeline of `SetupStepStrategy` instances; stops on first failure. ([previewOrchestrator.ts](src/runtime/orchestrator/previewOrchestrator.ts))
- **Default steps** —
  1. `GetOrCreateOrgStep` — find or provision a preview org
  2. `DeployMetadataStep` — push project metadata (cached)
  3. `AssignPermissionsStep` — assign permsets when the plugin requires it (cached)
- **`OrgManager`** — owns the preview-org lifecycle: reuse vs create, retry with exponential backoff on load (3 attempts, 1s/2s/4s), mark dirty on local change, delete on demand. Talks only to `IPreviewOrgStore` and `ISourceOrgResolver`. ([orgManager.ts](src/runtime/orgManager/orgManager.ts))
- **`createOrg`** — calls `PreviewOrgInfo` Tooling API, polls until ready, persists the result.
- **`OrgUtilsImpl`** — runtime-only impl of `OrgUtils`, constructed by the orchestrator. The host hands a `PluginOrgContext` view of it to plugins.

### plugins/ — Built-in Metadata Type Support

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

Each implements `getMetadataUIURL(orgContext, filePath)` and returns a relative path; the runtime composes the frontdoor URL.

## Key Contracts

### PreviewPlugin

```typescript
export interface PreviewPlugin {
  /** Plugin metadata: id, name, file patterns, capability flags */
  readonly metadata: PluginMetadata;

  /**
   * Compute the relative URL to navigate to in the preview org for the
   * given metadata file. Runtime composes the frontdoor URL.
   */
  getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string>;
}
```

### PluginMetadata

```typescript
export interface PluginMetadata {
  id: string; // e.g. 'salesforce.customApplication'
  name: string; // display name, e.g. 'Custom Application'
  version: string; // semver
  description?: string;
  author: string; // 'Salesforce' or third-party
  filePatterns: string[]; // ['**/*.app-meta.xml']
  assignPermsets?: boolean; // triggers AssignPermissionsStep
  priority?: number; // tiebreaker when multiple plugins match
}
```

### IPlatformContext

```typescript
export interface IPlatformContext {
  readonly fileSystem: IFileSystem;
  readonly logger: ILogger;
  readonly telemetry: ITelemetry;
  readonly ui: UIService;
  readonly previewOrgStore: IPreviewOrgStore;
  readonly sourceOrgResolver: ISourceOrgResolver;
  readonly pluginSettings?: Record<string, unknown>;
}
```

### PluginOrgContext vs OrgUtils

```typescript
// Passed to plugin code — narrow contract
export interface PluginOrgContext {
  querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T>;
}

// Runtime-only — never passed to plugin code
export interface OrgUtils extends PluginOrgContext {
  getFrontdoorUrl(redirectUri?: string): Promise<string>;
}
```

Plugins are framework-owned, so this isn't a trust boundary — it's a deliberately small API that keeps plugin code decoupled from org internals and host services. Plugins never see `Connection`, `Org`, access tokens, or `getFrontdoorUrl`.

## Development

```bash
# Install dependencies
npm install

# Compile
npm run compile

# Watch for changes
npm run watch

# Run tests
npm run test

# Run tests with coverage
npm run test:coverage
```

## Usage

### For Host Implementations (VS Code, App Studio, etc.)

1. Implement the platform abstractions (`IPlatformContext` and its dependencies)
2. Construct a `PluginManager` and call `loadPlugins()`
3. Construct an `OrgManager` with the platform context
4. On preview invocation, resolve `SourceOrgInfo`, hydrate an `Org` once via `Org.create(...)`, and hand it to a per-invocation `PreviewOrchestrator`
5. Open the composed frontdoor URL in the host's browser

### For Plugin Authors

1. Implement the `PreviewPlugin` interface
2. Define your `PluginMetadata` with file patterns and capability flags
3. Implement `getMetadataUIURL()` to return the relative URL path
4. Register the plugin in `src/plugins/index.ts`

## Design Principles

1. **Host-agnostic core** — no `vscode`, no Node-specific paths, no disk access in `runtime/` or `plugins/`. The runtime never resolves CLI auth state — hosts hydrate the source `Org` and pass it in.
2. **SDK has no CLI-core types** — `sdk/` does not import `@salesforce/core`; only `runtime/` does. Hosts can satisfy SDK contracts without pulling in the CLI core type tree.
3. **Single host entry point** — `IPlatformContext` is the one thing a new host has to construct.
4. **Pluggable pipeline** — `SetupStepRegistry` accepts new steps without changing the orchestrator.
5. **Narrow plugin contract** — plugins compile against `PluginOrgContext`, never the runtime-only `OrgUtils`.
