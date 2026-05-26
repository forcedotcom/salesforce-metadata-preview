// SDK exports
export { PreviewPlugin } from './plugins/previewPlugin';
export { PluginMetadata } from './plugins/pluginMetadata';

// Platform abstractions
export {
  IPlatformContext,
  IFileSystem,
  ILogger,
  ITelemetry,
  PreviewOrgExpiredError,
  isPreviewOrgExpiredError,
  IPreviewOrgStore,
  PreviewOrgMetadata,
  ISourceOrgResolver,
  SourceOrgInfo
} from './platform';

// UI exports
export { UIService } from './ui/UIService';

// Types exports
export { SalesforceError, isSalesforceError, ErrorBuilder, ErrorCategory, CategorizedError } from './types';

// Utils exports
export { OrgUtils, PluginOrgContext, Record } from './utils/orgUtils';
