// Public surface of `@salesforce/metadata-preview-core`. The runtime classes
// (`OrgManager`, `PreviewOrchestrator`, the steps, `OrgUtilsImpl`, `createOrg`,
// `PluginManager`) stay internal and are reachable only through the
// `PreviewEngine` facade. Hosts implement the narrow `IPreviewStorage` /
// `IProjectFiles` interfaces plus a `getSourceConnection` callback and let the
// engine compose the rest.

// SDK type surface — host-implemented contracts.
export type { PreviewOrgRecord, IPreviewStorage } from './sdk/previewStorage';
export type { IProjectFiles, ProjectFileStat } from './sdk/projectFiles';
export { SEED_PLAN_DIR } from './runtime/orchestrator/steps/seedData/seedPlanConstants';
export { SEED_LOCK_FILE } from './runtime/orchestrator/steps/seedData/seedLock';
export type { SeedDataConfig } from './runtime/orchestrator/contracts/setupStepConfig';
export type { PreviewContext } from './sdk/previewContext';
export type {
  PreviewResult,
  PreviewFailure,
  PreviewProvisionResult,
  PreviewDeployResult,
  PreviewAppUrlResult
} from './sdk/previewResult';
export { LogLevel } from './sdk/logger';
export type { ILogger } from './sdk/logger';
export type { IUIService } from './sdk/uiService';

// Telemetry contract (host-agnostic). The core pipeline emits low-cardinality
// per-step / deploy-scale events through this seam (a host implements it via
// `VSCodeTelemetryProvider` and wires it through `PreviewContext.telemetry`);
// `NoOpTelemetry` is the safe default for hosts that provide none.
export { TelemetrySpan, NoOpTelemetry, NoOpTelemetrySpan } from './sdk/telemetry';
export type { ITelemetry, ITelemetrySpan, TelemetryProperties, TelemetryMeasurements } from './sdk/telemetry';
// Core-emitted event names + the deploy-scale bucketer (non-fingerprinting).
export { CoreTelemetryEvent, bucketComponentScale } from './sdk/telemetryEvents';
export type { CoreTelemetryEventName, DeployScaleBucket } from './sdk/telemetryEvents';

// Re-exported so hosts and plugin authors can type their `getSourceConnection`
// callback and plugin SOQL paths without taking a separate transitive
// dependency on `@salesforce/core`.
export type { Connection } from '@salesforce/core';

// SDK plugin/util types — public plugin-author surface.
export type { PluginMetadata } from './sdk/pluginMetadata';
export type { PreviewPlugin } from './sdk/previewPlugin';
export type { SObjectRecord, PluginOrgContext } from './sdk/orgContext';
export { escapeSoql } from './sdk/soql';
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

// Built-in plugin classes. The agent plugin is exported as `BotMetadata` (its
// established public name); `AgentMetadata` is not exposed.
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

// The facade — the only runtime class hosts construct directly.
export { PreviewEngine } from './engine/PreviewEngine';
