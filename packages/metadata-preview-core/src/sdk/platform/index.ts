// Platform context
export { IPlatformContext } from './IPlatformContext';

// Platform abstractions
export { IFileSystem } from './IFileSystem';
export { ILogger } from './ILogger';
export { ITelemetry } from './ITelemetry';

// Storage abstractions
export { PreviewOrgExpiredError, isPreviewOrgExpiredError } from './PreviewOrgExpiredError';
export { IPreviewOrgStore, PreviewOrgMetadata } from './IPreviewOrgStore';
export { ISourceOrgResolver, SourceOrgInfo } from './ISourceOrgResolver';
