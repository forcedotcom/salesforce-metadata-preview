## Salesforce Metadata Previewer

A VS Code extension for previewing Salesforce metadata files with a plugin-based, host-agnostic architecture.

### Features

- **Preview Salesforce Metadata**: Right-click on supported metadata files (e.g., `.app-meta.xml`) and select "Preview in Org" to open them in your preview org
- **Plugin-based Architecture**: Extensible system for adding support for different metadata types
- **Host-agnostic Core**: Runtime and plugins are decoupled from VS Code; the same core can run in App Studio or another IDE via a thin host adapter
- **Smart Execution Prevention**: Prevents multiple simultaneous preview operations with user-friendly feedback
- **Intelligent Caching**: Automatically skips redundant deployments and permission set assignments for faster previews

### Architecture

This monorepo uses a two-package layout:

- **`@salesforce/metadata-preview-core`** ([packages/metadata-preview-core/](packages/metadata-preview-core/)) — host-agnostic core
  - `src/sdk/` — contracts only (plugin contracts, platform abstractions, UI service, shared types)
  - `src/runtime/` — orchestrator, plugin manager, org manager
  - `src/plugins/` — built-in metadata plugins
- **`salesforcedx-vscode-metadata-preview`** ([packages/salesforcedx-vscode-metadata-preview/](packages/salesforcedx-vscode-metadata-preview/)) — VS Code host adapter
  - `src/platform/` — VS Code implementations of SDK interfaces
  - `src/commands/` — extension command wiring
  - `src/watchers/` — file-system watchers

See [docs/DESIGN_ONE_PAGER.md](docs/DESIGN_ONE_PAGER.md) for the full design rationale.

### Development

**Install dependencies**:

```bash
npm install
```

**Build all packages**:

```bash
npm run compile
```

**Watch mode for development**:

```bash
npm run watch
```

**Clean build artifacts**:

```bash
npm run clean
```

**Package the extension**:

```bash
npm run package
```

This creates a `.vsix` file that can be installed in VS Code.

### Run the Extension

1. Open this folder in VS Code
2. Press `F5` to start a new Extension Development Host
3. Open a Salesforce project with metadata files
4. Right-click on a supported metadata file (e.g., `.app-meta.xml`) and select "Preview in Org"

The extension will:

- Automatically create or reuse a preview org
- Deploy your metadata (only if not already deployed)
- Assign required permission sets (only if not already assigned)
- Open the metadata in the VS Code embedded browser

**Note**: Multiple clicks are automatically prevented — if a preview is already in progress, subsequent clicks will show an info message.

### Creating a New Plugin

Plugins are framework-owned and live in [packages/metadata-preview-core/src/plugins/metadata/](packages/metadata-preview-core/src/plugins/metadata/). To add support for a new metadata type:

1. Create a new class in `packages/metadata-preview-core/src/plugins/metadata/` that implements `PreviewPlugin`
2. Define the `metadata` property with file patterns and capability flags
3. Implement `getMetadataUIURL()` to compute a relative URL — the runtime composes the frontdoor URL
4. Register the plugin in `packages/metadata-preview-core/src/plugins/index.ts`

Example:

```typescript
import { PreviewPlugin, PluginMetadata, PluginOrgContext } from '@salesforce/metadata-preview-core';

export class MyMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.myMetadata',
    name: 'My Metadata Type',
    version: '1.0.0',
    description: 'Preview my metadata type',
    author: 'Salesforce',
    filePatterns: ['**/*.mytype-meta.xml'],
    assignPermsets: false // Set to true if this metadata type requires permission sets
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    // Use orgContext.querySingleRecord(...) to fetch record data if needed
    // Return a relative URL path; the runtime composes the frontdoor URL
    return '/lightning/r/MyMetadata__c/recordId/view';
  }
}
```

### How the Preview Orchestrator Works

The runtime executes a registered pipeline of setup steps; the default pipeline is:

1. **GetOrCreateOrgStep** — finds an existing preview org or creates a new one
2. **DeployMetadataStep** — deploys project metadata (cached — skips if already deployed)
3. **AssignPermissionsStep** — assigns permission sets when the plugin requires it (cached — skips if already assigned)

Each step records completion state in `~/.sfdx/<orgId>.preview.json` to avoid redundant work on subsequent previews. Local file changes flip the org's `isDirty` flag and force a redeploy on the next preview.
