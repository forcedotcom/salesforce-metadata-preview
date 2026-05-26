// Plugin Manager exports
export { PluginManager, matchPattern } from './pluginManager';

// Orchestrator exports
export { PreviewOrchestrator } from './orchestrator/previewOrchestrator';
export { SetupStepRegistry } from './orchestrator/setupStepRegistry';

// Org Manager exports
export { OrgManager, PreviewOrgLoader, createOrg, deleteOrg } from './orgManager';

// Utils exports
export { OrgUtilsImpl } from './utils/orgUtilsImpl';
export { convertTo18CharId } from './utils/utils';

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

// Strategy pattern - Steps
export { GetOrCreateOrgStep } from './orchestrator/steps/getOrCreateOrg';
export { DeployMetadataStep, deployMetadata } from './orchestrator/steps/deployMetadata';
export { AssignPermissionsStep, assignPermset, scanPermissionSets } from './orchestrator/steps/assignPermissions';
