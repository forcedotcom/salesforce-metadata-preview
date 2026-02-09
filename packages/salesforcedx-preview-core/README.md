# @salesforce/salesforcedx-preview-core

Core framework and SDK for building Salesforce metadata preview plugins.

## Overview

This package provides the foundational interfaces, types, and utilities for the Salesforce Metadata Previewer system. It is IDE-agnostic and can be used across different development environments.

## Key Components

### Interfaces

- **`PreviewPlugin`**: Core interface that all metadata preview plugins must implement
- **`PluginMetadata`**: Metadata describing a plugin (ID, name, file patterns, etc.)
- **`UIService`**: Abstract interface for UI interactions (progress indicators, error messages)
- **`OrgUtils`**: Interface for org-related operations (queries, opening browser)

### Types

- **`Record`**: Salesforce record type with standard fields
- **`SalesforceError`**: Salesforce API error type

### Utilities

- **`Logger`**: Structured logging with context support
- **`isSalesforceError`**: Type guard for Salesforce API errors

## Usage

### Implementing a Preview Plugin

```typescript
import { PreviewPlugin, PluginMetadata, OrgUtils, Logger, Record } from '@salesforce/salesforcedx-preview-core';

interface MyMetadataRecord extends Record {
  Id: string;
  Name: string;
}

export class MyPlugin implements PreviewPlugin {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('MyPlugin');
  }

  readonly metadata: PluginMetadata = {
    id: 'my.plugin.id',
    name: 'My Plugin',
    version: '1.0.0',
    description: 'Preview my metadata type',
    author: 'Your Name',
    filePatterns: ['**/*.mytype-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: false
  };

  async getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string> {
    this.logger.info('Generating preview URL', { filePath });

    // Extract metadata name from file path
    const metadataName = filePath?.split('/').pop()?.split('.')[0];
    if (!metadataName) {
      throw new Error('Unable to determine metadata name from file path');
    }

    // Query for the metadata record (with SQL injection prevention)
    const escapedName = metadataName.replace(/'/g, "\\'");
    const query = `SELECT Id FROM MyMetadata__c WHERE Name = '${escapedName}'`;

    const result = await orgUtils.querySingleRecord<MyMetadataRecord>(query, { tooling: false });
    if (!result?.Id) {
      throw new Error(`Metadata '${metadataName}' not found in org`);
    }

    // Return relative URL for preview
    return `/lightning/r/MyMetadata__c/${result.Id}/view`;
  }
}
```

### Using the Logger

```typescript
const logger = new Logger('MyComponent');

logger.info('Info message');
logger.debug('Debug message', { key: 'value' });
logger.warn('Warning message');
logger.error('Error message', error);
```

### Implementing UIService

```typescript
import { UIService } from '@salesforce/salesforcedx-preview-core';

class MyUIService implements UIService {
  async withProgress<T>(message: string, task: () => Promise<T>): Promise<T> {
    // Show progress indicator
    return task();
  }

  showError(message: string): void {
    // Show error message
  }

  showWarning(message: string): void {
    // Show warning message
  }

  showInfo(message: string): void {
    // Show info message
  }
}
```

## API Reference

### PreviewPlugin

```typescript
interface PreviewPlugin {
  readonly metadata: PluginMetadata;
  getMetadataUIURL(orgUtils: OrgUtils, filePath: string): Promise<string>;
}
```

**Key Points:**

- Plugins should throw errors with descriptive messages - command handlers will display them to users
- Return relative URLs (e.g., `/lightning/app/{appId}`)
- Use `OrgUtils` for org operations (queries, browser operations)

### OrgUtils

```typescript
interface OrgUtils {
  readonly uiService: UIService;
  readonly org: Org;

  /**
   * Executes a SOQL query and returns a single record
   */
  querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T>;

  /**
   * Opens the org in a browser with optional redirect URI
   */
  openOrgUI(redirectUri?: string): Promise<void>;
}
```

### Record

```typescript
type Record = {
  [field: string]: any;
  Id?: string;
  attributes?: {
    type: string;
    url: string;
    [prop: string]: any;
  };
};
```

### PluginMetadata

```typescript
interface PluginMetadata {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  filePatterns: string[];
  supportsPreviewInIDE: boolean;
  assignPermsets?: boolean;
}
```

### UIService

```typescript
interface UIService {
  withProgress<T>(message: string, task: () => Promise<T>): Promise<T>;
  showError(message: string): void;
  showWarning(message: string): void;
  showInfo(message: string): void;
}
```

## License

Copyright (c) Salesforce
