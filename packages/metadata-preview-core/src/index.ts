// Public surface of `@salesforce/metadata-preview-core`. The runtime classes
// (`OrgManager`, `PreviewOrchestrator`, the steps, `OrgUtilsImpl`, `createOrg`,
// `PluginManager`) stay internal and are reachable only through the
// `PreviewEngine` facade. Hosts implement the narrow `IPreviewStorage` /
// `IProjectFiles` interfaces plus a `getSourceConnection` callback and let the
// engine compose the rest.

// SDK type surface — host-implemented contracts.
export type { PreviewOrgRecord, IPreviewStorage } from './sdk/previewStorage';
export type { IProjectFiles } from './sdk/projectFiles';
export type { PreviewContext } from './sdk/previewContext';
export type { PreviewResult } from './sdk/previewResult';
export { LogLevel } from './sdk/logger';
export type { ILogger } from './sdk/logger';
export type { IUIService } from './sdk/uiService';

// Re-exported so hosts and plugin authors can type their `getSourceConnection`
// callback and plugin SOQL paths without taking a separate transitive
// dependency on `@salesforce/core`.
export type { Connection } from '@salesforce/core';

// SDK plugin/util types — public plugin-author surface.
export type { PluginMetadata } from './sdk/pluginMetadata';
export type { PreviewPlugin } from './sdk/previewPlugin';
export type { SObjectRecord, PluginOrgContext } from './sdk/orgContext';
export type { SalesforceError } from './sdk/salesforceError';
export { isSalesforceError } from './sdk/salesforceError';

// Typed preview-org error hierarchy + guards + the server-contract constants.
export {
  PreviewOrgError,
  PreviewOrgIneligibleError,
  PreviewOrgTemporarilyUnavailableError,
  PreviewOrgCreationFailedError,
  PreviewOrgExpiredError,
  isPreviewOrgError,
  isRetryablePreviewOrgError,
  PREVIEW_TEMPORARILY_UNAVAILABLE_CODE,
  PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE,
  PREVIEW_ELIGIBILITY_MESSAGES
} from './sdk/previewOrgErrors';

// Built-in plugin classes. Only the `BotMetadata` alias was exported pre-phase-3;
// we preserve that exact name for back-compat with any downstream consumers and
// don't expose `AgentMetadata` itself.
export {
  CustomAppMetadata,
  FlowMetadata,
  FlexiPageMetadata,
  CustomObjectMetadata,
  ApexClassMetadata,
  BotMetadata,
  PermissionSetMetadata,
  getAllPlugins
} from './plugins';

// The high-level facade. This is the only runtime class hosts need to construct
// directly. Everything else (`OrgManager`, `PreviewOrchestrator`, `OrgUtilsImpl`,
// the steps, `createOrg`, `PluginManager`) stays runtime-internal and is
// reachable via the engine.
export { PreviewEngine } from './engine/PreviewEngine';
