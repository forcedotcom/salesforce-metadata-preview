# @salesforce/salesforcedx-preview-core

Core framework and SDK for building Salesforce metadata preview plugins.

## Overview

This package provides the foundational interfaces, types, and utilities for the Salesforce Metadata Previewer system. It is IDE-agnostic and can be used across different development environments.

## Key Components

### Interfaces

- **`PreviewPlugin`**: Core interface that all metadata preview plugins must implement
- **`PluginMetadata`**: Metadata describing a plugin (ID, name, file patterns, etc.)
- **`UIService`**: Abstract interface for UI interactions (progress indicators, error messages)
- **`OrgInfo`**: Salesforce org connection information

### Utilities

- **`Logger`**: Structured logging with context support
- **`isSalesforceError`**: Type guard for Salesforce API errors

## Usage

### Implementing a Preview Plugin

```typescript
import { PreviewPlugin, PluginMetadata, UIService, OrgInfo, Logger } from '@salesforce/salesforcedx-preview-core';

export class MyPlugin implements PreviewPlugin {
  private logger: Logger;
  private uiService!: UIService;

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
    supportsPreviewInIDE: false
  };

  initialize(uiService: UIService): void {
    this.uiService = uiService;
    this.logger.info('Plugin initialized');
  }

  async openPreview(orgInfo: OrgInfo, filePath: string): Promise<void> {
    this.logger.info('Opening preview', { filePath });
    // Implementation here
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
  initialize(uiService: UIService): void;
  openPreview(orgInfo: OrgInfo, filePath: string): Promise<void>;
}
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

### OrgInfo

```typescript
interface OrgInfo {
  apiVersion: string;
  orgId: string;
  instanceUrl: string;
  username: string;
  accessToken: string;
  orgAlias?: string;
}
```

## License

Copyright (c) Salesforce
