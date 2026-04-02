/**
 * Default timeout for setup steps (3 minutes)
 */
export const DEFAULT_STEP_TIMEOUT = 3 * 60 * 1000;

/**
 * Base configuration for all setup steps
 */
export interface BaseStepConfig {
  /** Whether this step is enabled */
  enabled?: boolean;

  /** Custom timeout in milliseconds */
  timeout?: number;

  /** Maximum retry attempts on failure */
  maxRetries?: number;
}

/**
 * Configuration for deploy metadata step
 */
export interface DeployMetadataConfig extends BaseStepConfig {
  /** Skip deployment if no changes detected */
  skipIfNoChanges?: boolean;

  /** Ignore deployment warnings */
  ignoreWarnings?: boolean;

  /** Test level for deployment */
  testLevel?: 'NoTestRun' | 'RunSpecifiedTests' | 'RunLocalTests' | 'RunAllTestsInOrg';

  /** Run specific tests */
  runTests?: string[];
}

/**
 * Configuration for assign permissions step
 */
export interface AssignPermissionsConfig extends BaseStepConfig {
  /** Only assign these permission sets (whitelist) */
  allowedPermsets?: string[];

  /** Skip these permission sets (blacklist) */
  excludedPermsets?: string[];

  /** Fail if permission set already assigned */
  failOnDuplicate?: boolean;
}

/**
 * Configuration for get or create org step
 */
export interface GetOrCreateOrgConfig extends BaseStepConfig {
  /** Prefer existing org over creating new one */
  preferExisting?: boolean;

  /** Auto-delete org if older than X days */
  maxOrgAgeInDays?: number;
}

/**
 * Map of step names to their configurations
 */
export interface StepConfigMap {
  deployMetadata?: DeployMetadataConfig;
  assignPermissions?: AssignPermissionsConfig;
  getOrCreateOrg?: GetOrCreateOrgConfig;
  [stepName: string]: BaseStepConfig | undefined;
}
