# @salesforce/salesforcedx-preview-org-utils

Shared org lifecycle and orchestration utilities for metadata preview flows.

## What This Package Contains

- `OrgManager`: creates, discovers, and tracks preview orgs for the active source org
- `PreviewOrchestrator`: runs ordered setup steps to prepare an org for preview
- `SetupStepRegistry`: register/unregister/customize setup steps
- `OrgUtilsImpl`: concrete `OrgUtils` implementation (query + open browser)
- Step APIs and contracts for strategy-based setup customization
- Services:
  - `deployMetadata(org, sourcePath, timeout?)`
  - `assignPermset(org, permsetNames)`
  - `scanPermissionSets(projectSourcePath)`

## Default Setup Flow

`PreviewOrchestrator` registers these steps in order:

1. `getOrCreateOrg`
2. `deployMetadata`
3. `assignPermissions` (only when `assignPermsets=true`)

`deployMetadata` is skipped when the preview-org config marks deployment as already complete.

## Quick Example

```typescript
import { OrgManager, PreviewOrchestrator } from '@salesforce/salesforcedx-preview-org-utils';
import { UIService } from '@salesforce/salesforcedx-preview-core';

const orgManager = new OrgManager(uiService as UIService);
const orchestrator = new PreviewOrchestrator(uiService as UIService, orgManager);

const org = await orchestrator.setupPreviewOrg('/workspace/force-app/main/default', true);
if (!org) {
  throw new Error('Preview org setup failed');
}
```

## Customizing Step Behavior

`setupPreviewOrg` accepts a `StepConfigMap` for per-step configuration:

```typescript
await orchestrator.setupPreviewOrg('/workspace/force-app/main/default', true, {
  deployMetadata: { timeout: 5 * 60 * 1000, testLevel: 'NoTestRun' },
  assignPermissions: { excludedPermsets: ['AdminOnlyPermset'] }
});
```

## Notes

- Permission set scanning reads from `<projectSourcePath>/permissionsets`.
- `deleteOrg` is exported for compatibility, but currently contains placeholder logic.
- Preview org cleanup is handled by `OrgManager` methods such as `deleteCurrentPreviewOrg()` and `deleteAllPreviewOrgs()`.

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
