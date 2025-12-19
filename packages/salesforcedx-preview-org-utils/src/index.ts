// Export the factory pattern (recommended)
export { createOrgUtils, OrgUtilsContext } from './serviceContext';

// Export orchestrator for high-level workflows
export { PreviewOrchestrator } from './previewOrchestrator';

// Export individual functions for backward compatibility or direct usage
export { getOrCreatePreviewOrg } from './orgService/createOrg';
export { deployMetadata } from './deployService/deployMetadata';
export { assignPermset } from './accessService/assignPermset';

export { OrgInfo } from '@salesforce/salesforcedx-preview-core';
