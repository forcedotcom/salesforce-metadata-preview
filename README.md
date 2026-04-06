## Salesforce Metadata Previewer

A VS Code extension for previewing Salesforce metadata files with a plugin-based architecture.

### Features

- **Preview Salesforce Metadata**: Right-click on supported metadata files (e.g., `.app-meta.xml`) and select "Preview in Org" to open them in your preview org
- **Plugin-based Architecture**: Extensible system for adding support for different metadata types
- **IDE-agnostic Core**: Plugin implementations are decoupled from VS Code, making them reusable across different IDEs
- **Smart Execution Prevention**: Prevents multiple simultaneous preview operations with user-friendly feedback
- **Intelligent Caching**: Automatically skips redundant deployments and permission set assignments for faster previews

### Architecture

This project uses a monorepo structure with the following packages:

- **`salesforcedx-preview-core`**: Core framework with SDK interfaces (`PreviewPlugin`, `PluginMetadata`), `Logger`, `UIService`, and shared types
- **`salesforcedx-preview-org-utils`**: Utilities for Salesforce org authentication and management
- **`salesforcedx-metadata-preview-plugins`**: Plugin implementations for different metadata types (e.g., Custom Applications)
- **`salesforcedx-vscode-metadata-preview`**: VS Code extension that integrates the core framework with VS Code-specific implementations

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
- Open the metadata in your browser

**Note**: Multiple clicks are automatically prevented - if a preview is already in progress, subsequent clicks will show an info message.

### Creating a New Plugin

To add support for a new metadata type:

1. Create a new class in `packages/salesforcedx-metadata-preview-plugins/src/metadata/` that implements `PreviewPlugin`
2. Implement the `initialize()` and `openPreview()` methods
3. Define the `metadata` property with file patterns and plugin information
4. Add the plugin instance to the `getAllPlugins()` function in `packages/salesforcedx-metadata-preview-plugins/src/index.ts`

Example:

```typescript
import { PreviewPlugin, PluginMetadata, PluginOrgContext, Logger } from '@salesforce/salesforcedx-preview-core';

export class MyMetadata implements PreviewPlugin {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('MyMetadata');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.myMetadata',
    name: 'My Metadata Type',
    version: '1.0.0',
    description: 'Preview my metadata type',
    author: 'Salesforce',
    filePatterns: ['**/*.mytype-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: false // Set to true if this metadata type requires permission sets
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    this.logger.info('Generating preview URL', { filePath });

    // Use orgContext.querySingle() to fetch record data if needed
    // const record = await orgContext.querySingle('SELECT Id FROM MyMetadata__c WHERE Name = ?', { tooling: false });

    // Implementation here - return relative URL path
    // The org URL will be automatically prepended
    return '/lightning/r/MyMetadata__c/recordId/view';
  }
}
```

### How the Preview Orchestrator Works

The extension uses an orchestrator pattern with multiple setup steps:

1. **GetOrCreateOrgStep**: Finds an existing preview org or creates a new one
2. **DeployMetadataStep**: Deploys project metadata to the org (cached - skips if already deployed)
3. **AssignPermissionsStep**: Assigns permission sets if required by the plugin (cached - skips if already assigned)

Each step stores completion status in `~/.sfdx/<orgId>.preview.json` to avoid redundant operations on subsequent previews.
