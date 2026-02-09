// Export the factory pattern (recommended)
export { createOrgUtils, OrgUtilsContext } from './orchestratorUtils/utils';

// Export orchestrator for high-level workflows
export { PreviewOrchestrator } from './previewOrchestrator';

// Export OrgManager
export { OrgManager } from './orgManager';

// Export individual functions for backward compatibility or direct usage
export { deployMetadata } from './deployService/deployMetadata';
export { assignPermset } from './accessService/assignPermset';

// Export config
export { PreviewOrgConfig, PreviewOrgFields } from './config/previewOrgConfig';

export { OrgInfo } from '@salesforce/salesforcedx-preview-core';
