# @salesforce/salesforcedx-preview-core

Core SDK contracts and shared utilities for Salesforce metadata preview workflows.

## What This Package Contains

- `PreviewPlugin`: plugin contract for metadata-specific preview behavior
- `PluginMetadata`: metadata model used by plugin registration and routing
- `PluginOrgContext`: restricted org query interface exposed to plugins
- `OrgUtils`: internal org utility contract used by host applications
- `UIService`: host-implemented UI abstraction for progress and messages
- `Logger` and `LogLevel`: shared structured logging utilities
- `Record`, `SalesforceError`, `isSalesforceError`: shared types and helpers

## Install

```bash
npm install @salesforce/salesforcedx-preview-core
```

## Quick Example: Implementing A Plugin

```typescript
import { Logger, PluginMetadata, PluginOrgContext, PreviewPlugin, Record } from '@salesforce/salesforcedx-preview-core';

interface MyRecord extends Record {
  Id: string;
}

export class MyMetadataPlugin implements PreviewPlugin {
  private readonly logger = new Logger('MyMetadataPlugin');

  readonly metadata: PluginMetadata = {
    id: 'example.myMetadata',
    name: 'My Metadata',
    version: '1.0.0',
    author: 'Salesforce',
    filePatterns: ['**/*.mytype-meta.xml'],
    supportsPreviewInIDE: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    this.logger.info('Resolving preview URL', { filePath });
    const query = 'SELECT Id FROM MyObject__c LIMIT 1';
    const record = await orgContext.querySingleRecord<MyRecord>(query, { tooling: false });
    return `/lightning/r/MyObject__c/${record.Id}/view`;
  }
}
```

## Scripts

- `npm run compile` - compile TypeScript with project references
- `npm run watch` - watch mode compilation
- `npm run test` - run Jest tests
- `npm run test:coverage` - run tests with coverage
- `npm run test:watch` - run tests in watch mode
- `npm run clean` - remove generated output and coverage
- `npm run lint` - placeholder (`No lint configured`)

## License

Copyright (c) Salesforce
