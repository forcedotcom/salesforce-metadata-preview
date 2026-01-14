# @salesforce/salesforcedx-metadata-preview-plugins

Plugin implementations for previewing different Salesforce metadata types.

## Overview

This package contains the plugin implementations that enable preview functionality for various Salesforce metadata types. Each plugin implements the `PreviewPlugin` interface from `@salesforce/salesforcedx-preview-core`.

## Available Plugins

### Custom Application Plugin

Provides preview functionality for Salesforce Custom Application metadata files (`.app-meta.xml`).

**Features:**

- Opens the custom application in the Salesforce org
- Automatically assigns permission sets if configured
- Constructs the correct URL for the application

**File Patterns:**

- `**/*.app-meta.xml`

## Usage

```typescript
import { getAllPlugins } from '@salesforce/salesforcedx-metadata-preview-plugins';

// Get all available plugins
const plugins = getAllPlugins();

// Register with a plugin manager
for (const plugin of plugins) {
  pluginManager.registerPlugin(plugin);
}
```

## Creating a New Plugin

To add support for a new metadata type:

1. Create a new file in `src/metadata/` (e.g., `myMetadata.ts`)
2. Implement the `PreviewPlugin` interface
3. Export the plugin instance in `src/index.ts`

### Example Plugin

```typescript
import { PreviewPlugin, PluginMetadata, UIService, OrgInfo, Logger } from '@salesforce/salesforcedx-preview-core';

export class MyMetadataPlugin implements PreviewPlugin {
  private logger: Logger;
  private uiService!: UIService;

  constructor() {
    this.logger = new Logger('MyMetadataPlugin');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.myMetadata',
    name: 'My Metadata',
    version: '1.0.0',
    description: 'Preview my metadata type',
    author: 'Salesforce',
    filePatterns: ['**/*.mytype-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: true // Optional: assign permission sets before preview
  };

  initialize(uiService: UIService): void {
    this.uiService = uiService;
    this.logger.info('Plugin initialized');
  }

  async openPreview(orgInfo: OrgInfo, filePath: string): Promise<void> {
    this.logger.info('Opening preview', { filePath });

    // Parse metadata file
    // Construct preview URL
    const previewUrl = `${orgInfo.instanceUrl}/path/to/preview`;

    this.uiService.showInfo(`Opening preview: ${previewUrl}`);

    // Open URL in default browser using the open package
    const open = require('open');
    await open(previewUrl);
  }
}

export const myMetadataPlugin = new MyMetadataPlugin();
```

Then add to `src/index.ts`:

```typescript
import { myMetadataPlugin } from './metadata/myMetadata';

export function getAllPlugins(): PreviewPlugin[] {
  return [
    customAppPlugin,
    myMetadataPlugin // Add your plugin here
  ];
}
```

## Plugin Structure

Each plugin must:

1. Implement the `PreviewPlugin` interface
2. Define metadata with unique ID and file patterns
3. Initialize with a `UIService` instance
4. Implement `openPreview()` to handle the preview logic

## Dependencies

- `@salesforce/salesforcedx-preview-core`: Core interfaces and utilities
- `open`: Opens URLs in the default browser

## Scripts

- `npm run compile` – Build the TypeScript sources
- `npm run watch` – Rebuild on changes
- `npm run clean` – Remove generated artifacts

## License

Copyright (c) Salesforce
