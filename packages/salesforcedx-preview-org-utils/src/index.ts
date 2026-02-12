// Orchestrator exports
export { PreviewOrchestrator } from './orchestrator/previewOrchestrator';
export { SetupStepRegistry } from './orchestrator/setupStepRegistry';

// Org Manager exports
export { OrgManager, createOrg, deleteOrg } from './orgManager';

// Config exports
export { PreviewOrgConfig, PreviewOrgFields } from './config/previewOrgConfig';

// Utils exports
export { OrgUtilsImpl } from './utils/orgUtilsImpl';

// Strategy pattern - Contracts
export { SetupStepStrategy } from './orchestrator/contracts/setupStep';
export { SetupContext, SetupStepResult } from './orchestrator/contracts/setupContext';
export {
  BaseStepConfig,
  DeployMetadataConfig,
  AssignPermissionsConfig,
  GetOrCreateOrgConfig,
  StepConfigMap
} from './orchestrator/contracts/setupStepConfig';

// Strategy pattern - Base class
export { BaseSetupStep } from './orchestrator/base/baseSetupStep';

// Strategy pattern - Events
export { StepEvent, StepEventType, StepEventHandler } from './orchestrator/events/stepEvents';
export { StepEventEmitter } from './orchestrator/events/stepEventEmitter';

// Strategy pattern - Steps
export { GetOrCreateOrgStep } from './orchestrator/steps/getOrCreateOrg';
export { DeployMetadataStep, deployMetadata } from './orchestrator/steps/deployMetadata';
export { AssignPermissionsStep, assignPermset, PermissionSetScanner } from './orchestrator/steps/assignPermissions';
