/**
 * Canonical names of the registered preview-org setup steps. This is the
 * single source of truth for the step-name strings used by
 * `SetupStepStrategy.name`, `StepConfigMap` keys, and `stopAfter` callers, so
 * a typo/rename is caught at compile time instead of only by the orchestrator's
 * runtime `stopAfter` validation guard.
 */
export enum StepName {
  GetOrCreateOrg = 'getOrCreateOrg',
  DeployMetadata = 'deployMetadata',
  AssignPermissions = 'assignPermissions',
  SeedData = 'seedData'
}
