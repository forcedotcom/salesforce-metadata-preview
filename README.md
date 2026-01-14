## Salesforce Metadata Previewer

A VS Code extension for previewing Salesforce metadata files with a plugin-based architecture.

### Features

- **Preview Salesforce Metadata**: Right-click on supported metadata files (e.g., `.app-meta.xml`) and select "Preview Metadata" to open them in your org
- **Plugin-based Architecture**: Extensible system for adding support for different metadata types
- **IDE-agnostic Core**: Plugin implementations are decoupled from VS Code, making them reusable across different IDEs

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
4. Right-click on a supported metadata file (e.g., `.app-meta.xml`) and select "Preview Metadata"

### Creating a New Plugin

To add support for a new metadata type:

1. Create a new class in `packages/salesforcedx-metadata-preview-plugins/src/metadata/` that implements `PreviewPlugin`
2. Implement the `initialize()` and `openPreview()` methods
3. Define the `metadata` property with file patterns and plugin information
4. Add the plugin instance to the `getAllPlugins()` function in `packages/salesforcedx-metadata-preview-plugins/src/index.ts`

Example:

```typescript
import { PreviewPlugin, PluginMetadata, UIService, OrgInfo, Logger } from '@salesforce/salesforcedx-preview-core';

export class MyMetadata implements PreviewPlugin {
  private logger: Logger;
  private uiService!: UIService;

  constructor() {
    this.logger = new Logger('MyMetadata');
  }

  initialize(uiService: UIService): void {
    this.uiService = uiService;
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.myMetadata',
    name: 'My Metadata Type',
    version: '1.0.0',
    description: 'Preview my metadata type',
    author: 'Salesforce',
    filePatterns: ['**/*.mytype-meta.xml'],
    supportsPreviewInIDE: false
  };

  async openPreview(org: OrgInfo, filePath: string): Promise<void> {
    this.logger.info('Opening preview', { filePath });
    // Implementation here
  }
}
```
