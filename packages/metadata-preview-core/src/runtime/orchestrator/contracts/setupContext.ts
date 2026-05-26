import { Org } from '@salesforce/core';
import { IPlatformContext } from '../../../sdk';
import { StepConfigMap } from './setupStepConfig';

/**
 * Result of a setup step execution
 */
export interface SetupStepResult {
  success: boolean;
  message?: string;
  error?: unknown;
  data?: any;
}

/**
 * Shared context passed between setup steps. Host services are reached
 * through {@link platform}; only step-relevant state lives here directly.
 */
export interface SetupContext {
  /** The preview org being set up */
  org?: Org;

  /** Path to the project source directory */
  projectSourcePath: string;

  /** Whether to assign permission sets */
  assignPermsets: boolean;

  /** Host services (logger, file system, UI, stores) */
  platform: IPlatformContext;

  /** Results from previously executed steps */
  results: Map<string, SetupStepResult>;

  /** Configuration for individual steps */
  stepConfigs?: StepConfigMap;
}
