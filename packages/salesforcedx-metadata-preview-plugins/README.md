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
import { PreviewPlugin, PluginMetadata, OrgUtils, Logger, Record } from '@salesforce/salesforcedx-preview-core';

interface MyMetadataRecord extends Record {
  Id: string;
  Name: string;
}

export class MyMetadataPlugin implements PreviewPlugin {
  private readonly logger: Logger;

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

  async getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string> {
    this.logger.info('Generating preview URL', { filePath });

    // Extract metadata name from file path
    const metadataName = filePath?.split('/').pop()?.split('.')[0];
    if (!metadataName) {
      throw new Error('Unable to determine metadata name from file path');
    }

    // Query org for metadata record (escape single quotes to prevent SQL injection)
    const escapedName = metadataName.replace(/'/g, "\\'");
    const query = `SELECT Id FROM MyMetadata__c WHERE Name = '${escapedName}'`;

    try {
      const result = await orgUtils.querySingleRecord<MyMetadataRecord>(query, { tooling: false });

      if (!result?.Id) {
        throw new Error(`Metadata '${metadataName}' not found in org`);
      }

      // Return relative URL for preview
      const previewUrl = `/lightning/r/MyMetadata__c/${result.Id}/view`;
      this.logger.info('Generated preview URL', { metadataName, previewUrl });
      return previewUrl;
    } catch (error) {
      this.logger.error('Failed to generate preview URL', error);
      throw error;
    }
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

## Plugin Contract

### PreviewPlugin Interface

```typescript
interface PreviewPlugin {
  readonly metadata: PluginMetadata;
  getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string>;
}
```

### Key Points

1. **No UIService dependency**: Plugins should only throw errors with clear messages. The command handler will display them to users.
2. **Use OrgUtils**: Access `orgUtils.querySingleRecord()` for SOQL queries and `orgUtils.openOrgUI()` for browser operations.
3. **Return relative URLs**: Return paths like `/lightning/app/appId` or `/lightning/r/Object/recordId/view`.
4. **SQL injection prevention**: Always escape user input in SOQL queries using `value.replace(/'/g, "\\'")`.
5. **Error handling**: Throw errors with descriptive messages - they'll be caught and shown to users by the command handler.

## Plugin Structure

Each plugin must:

1. Implement the `PreviewPlugin` interface
2. Define metadata with unique ID and file patterns
3. Implement `getMetadataUIURL()` to return a relative URL for the metadata preview
4. Use `OrgUtils` for org operations (queries, opening browser)

## Dependencies

- `@salesforce/salesforcedx-preview-core`: Core interfaces and utilities

## Scripts

- `npm run compile` – Build the TypeScript sources
- `npm run watch` – Rebuild on changes
- `npm run clean` – Remove generated artifacts

## License

Copyright (c) Salesforce
