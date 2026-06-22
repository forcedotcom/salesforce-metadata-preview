/**
 * Default timeout for setup steps (3 minutes)
 */
export const DEFAULT_STEP_TIMEOUT = 3 * 60 * 1000;

/**
 * Timeout for polling preview-org creation to completion, INCLUDING best-effort
 * access-token population after Status==='CREATED' (a per-minute upstream cron mints
 * the token once CName propagation completes). Provisional 5 min; tune to upstream
 * p95/p99 once prod0 data is available. Governs BOTH the inner PollingClient timeout
 * (createOrg.ts) and is the basis for the outer per-step timeout (getOrCreateOrgStep),
 * ensuring inner <= outer so the orchestrator does not abort a still-legitimate poll.
 */
export const PREVIEW_ORG_POLL_TIMEOUT_MS = 5 * 60 * 1000;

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

  /**
   * Base delay (ms) before the first retry. The retry layer applies
   * exponential backoff from this base (`retryDelayMs * 2^(attempt-1)`), capped
   * at {@link maxRetryDelayMs}. Defaults to 1000ms (a 1s/2s/4s… backoff) when unset.
   */
  retryDelayMs?: number;

  /**
   * Upper bound (ms) for the exponential-backoff delay. Defaults to 10000ms when
   * unset. Raise this when a step uses a large {@link retryDelayMs} (e.g. the
   * preview-org create cycle waits ~60s) so the cap doesn't clamp the base.
   */
  maxRetryDelayMs?: number;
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
}

/**
 * Configuration for assign permissions step
 */
export interface AssignPermissionsConfig extends BaseStepConfig {
  /** Only assign these permission sets (whitelist) */
  allowedPermsets?: string[];

  /** Skip these permission sets (blacklist) */
  excludedPermsets?: string[];
}

/** Configuration for the get-or-create-org step. */
export interface GetOrCreateOrgConfig extends BaseStepConfig {}

/**
 * Map of step names to their configurations
 */
export interface StepConfigMap {
  deployMetadata?: DeployMetadataConfig;
  assignPermissions?: AssignPermissionsConfig;
  getOrCreateOrg?: GetOrCreateOrgConfig;
  [stepName: string]: BaseStepConfig | undefined;
}
