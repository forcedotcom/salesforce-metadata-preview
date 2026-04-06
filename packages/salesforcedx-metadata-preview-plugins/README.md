# @salesforce/salesforcedx-metadata-preview-plugins

Built-in metadata preview plugin implementations for Salesforce DX.

## Available Plugins

This package currently exports plugins for:

- Custom Application (`**/*.app-meta.xml`)
- Flow (`**/*.flow-meta.xml`)
- Lightning Page / FlexiPage (`**/*.flexipage-meta.xml`)
- Custom Object (`**/*.object-meta.xml`)
- Apex Class (`**/*.cls`)
- Agent / Bot (`**/*.bot-meta.xml`)
- Permission Set (`**/*.permissionset-meta.xml`)

## Public API

- `getAllPlugins()` - returns instantiated built-in plugins
- Named exports for each plugin class:
  - `CustomAppMetadata`
  - `FlowMetadata`
  - `FlexiPageMetadata`
  - `CustomObjectMetadata`
  - `ApexClassMetadata`
  - `BotMetadata` (alias export of `AgentMetadata`)
  - `PermissionSetMetadata`

## Usage

```typescript
import { getAllPlugins } from '@salesforce/salesforcedx-metadata-preview-plugins';

const plugins = getAllPlugins();
plugins.forEach(plugin => {
  console.log(plugin.metadata.name, plugin.metadata.filePatterns);
});
```

## Creating A New Plugin

1. Add a new file under `src/metadata`.
2. Implement `PreviewPlugin` from `@salesforce/salesforcedx-preview-core`.
3. Export the plugin class from `src/index.ts`.
4. Add an instance to `getAllPlugins()` in `src/index.ts`.

Plugins receive a restricted org context (`PluginOrgContext`) and should:

- query only the data needed to resolve a destination URL
- return a relative Salesforce URL
- throw clear errors when metadata is not found

## Example Implementation

```typescript
import { Logger, PluginMetadata, PluginOrgContext, PreviewPlugin, Record } from '@salesforce/salesforcedx-preview-core';
import * as path from 'path';

interface DashboardRecord extends Record {
  Id: string;
}

export class DashboardMetadata implements PreviewPlugin {
  private readonly logger = new Logger('DashboardMetadata');

  readonly metadata: PluginMetadata = {
    id: 'salesforce.dashboard',
    name: 'Dashboard',
    version: '1.0.0',
    author: 'Salesforce',
    description: 'Preview dashboard in Analytics Studio',
    filePatterns: ['**/*.dashboard-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    const dashboardName = path.basename(filePath, '.dashboard-meta.xml');
    if (!dashboardName) {
      throw new Error('Unable to determine dashboard name from file path');
    }

    const escapedName = dashboardName.replace(/'/g, "\\'");
    const query = `SELECT Id FROM Dashboard WHERE DeveloperName = '${escapedName}'`;
    const dashboard = await orgContext.querySingleRecord<DashboardRecord>(query, { tooling: false });

    if (!dashboard?.Id) {
      this.logger.error('Dashboard not found in org', { dashboardName });
      throw new Error(`Dashboard '${dashboardName}' not found in org`);
    }

    return `/lightning/r/Dashboard/${dashboard.Id}/view`;
  }
}
```

Then wire it into `src/index.ts` (required):

```typescript
import { DashboardMetadata } from './metadata/dashboard';

// Required: export the class from this package entrypoint
export { DashboardMetadata } from './metadata/dashboard';

export function getAllPlugins(): PreviewPlugin[] {
  return [
    // existing plugins...
    new DashboardMetadata()
  ];
}
```

Both steps are required. If the class is not exported from `src/index.ts`, consumers cannot import it directly.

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
