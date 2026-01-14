# @salesforce/salesforcedx-preview-org-utils

Utilities for Salesforce org operations including deployment, permission set assignment, and org management.

## Overview

This package provides utilities for interacting with Salesforce orgs, handling metadata deployments, and managing preview org lifecycles. It wraps Salesforce CLI operations with progress tracking and error handling.

## Key Components

### OrgManager

Manages a single preview org instance throughout its lifecycle.

```typescript
import { OrgManager } from '@salesforce/salesforcedx-preview-org-utils';
import { UIService } from '@salesforce/salesforcedx-preview-core';

const orgManager = new OrgManager(uiService);

// Get or create preview org (returns cached instance if available)
const orgInfo = await orgManager.getOrCreatePreviewOrg();

// Get current org without creating new one
const currentOrg = orgManager.getCurrentOrg();

// Delete org when no longer needed
orgManager.deleteOrg();
```

### PreviewOrchestrator

High-level orchestrator for setting up preview orgs with deployment and permission sets.

```typescript
import { PreviewOrchestrator } from '@salesforce/salesforcedx-preview-org-utils';

const orchestrator = new PreviewOrchestrator(uiService, orgManager);

// Setup preview org with deployment and optional permission sets
const orgInfo = await orchestrator.setupPreviewOrg(
  '/path/to/force-app/main/default',
  true // assignPermsets - assigns permission sets from project
);
```

**Features:**

- Gets or creates preview org
- Deploys metadata from specified path
- Optionally assigns permission sets found in project
- Handles errors with user-friendly messages

### OrgUtilsContext

Provides utilities for common org operations with integrated UI feedback.

```typescript
import { createOrgUtils } from '@salesforce/salesforcedx-preview-org-utils';

const orgUtils = createOrgUtils(uiService);

// Get org info by alias
const orgInfo = await orgUtils.getOrgInfo('myOrgAlias');

// Deploy metadata (shows progress indicator)
await orgUtils.deployMetadata(orgInfo, '/path/to/source');

// Assign permission sets (shows progress indicator)
await orgUtils.assignPermset(orgInfo, ['PermSet1', 'PermSet2']);
```

## Services

### Deploy Service

Deploys metadata to a Salesforce org using the Source Deploy Retrieve library.

```typescript
import { deployMetadata } from '@salesforce/salesforcedx-preview-org-utils';

const result = await deployMetadata(orgInfo, projectSourcePath);
console.log(`Deployment ${result.response.success ? 'succeeded' : 'failed'}`);
```

**Features:**

- Real-time progress tracking
- Component-level deployment status
- Automatic error handling
- Uses Salesforce Source Deploy Retrieve library

### Permission Set Assignment Service

Assigns permission sets to users in a Salesforce org.

```typescript
import { assignPermset } from '@salesforce/salesforcedx-preview-org-utils';

await assignPermset(orgInfo, ['AdminPermSet', 'UserPermSet']);
```

**Features:**

- Batch assignment support
- Automatic duplicate detection (skips already assigned)
- Individual error handling per permission set
- Detailed logging

## Architecture

### OrgManager Design

The `OrgManager` maintains a singleton instance of a preview org:

- **Caching**: Returns existing org if available, avoiding unnecessary API calls
- **Lifecycle Management**: Provides explicit control over org creation and deletion
- **UI Integration**: Uses `UIService` for progress indicators during org operations

### OrgUtils Pattern

The `OrgUtilsContext` wraps service calls with:

- **Progress Tracking**: Automatic `UIService.withProgress()` for long operations
- **Error Handling**: Catches and displays user-friendly error messages
- **Clean API**: Simple, composable methods for common org operations

### PreviewOrchestrator Workflow

1. Get or create preview org via `OrgManager`
2. Deploy metadata to the org
3. Optionally scan and assign permission sets from project
4. Return org info for preview operations

## Usage Example

Complete workflow for setting up a preview org:

```typescript
import { OrgManager, PreviewOrchestrator } from '@salesforce/salesforcedx-preview-org-utils';
import { UIService } from '@salesforce/salesforcedx-preview-core';

// Initialize
const orgManager = new OrgManager(uiService);
const orchestrator = new PreviewOrchestrator(uiService, orgManager);

// Setup preview org with deployment
const orgInfo = await orchestrator.setupPreviewOrg(
  '/workspace/force-app/main/default',
  true // Assign permission sets
);

if (orgInfo) {
  console.log(`Preview org ready: ${orgInfo.username}`);
  console.log(`Org ID: ${orgInfo.orgId}`);
  console.log(`Instance URL: ${orgInfo.instanceUrl}`);
}

// Later, when done with preview
orgManager.deleteOrg();
```

## Error Handling

All services throw errors that can be caught and handled:

```typescript
try {
  await orgUtils.deployMetadata(orgInfo, sourcePath);
} catch (error) {
  // Error already shown to user via UIService
  console.error('Deployment failed:', error);
}
```

## Dependencies

- `@salesforce/core`: Salesforce CLI core library
- `@salesforce/source-deploy-retrieve`: Metadata deployment
- `@salesforce/salesforcedx-preview-core`: Core interfaces and types

## Scripts

- `npm run compile` – Build the TypeScript sources
- `npm run watch` – Rebuild on changes
- `npm run clean` – Remove generated artifacts

## License

Copyright (c) Salesforce
