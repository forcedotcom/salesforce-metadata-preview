import { Org } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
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
 * Shared context passed between setup steps
 */
export interface SetupContext {
  /** The org instance being set up */
  org?: Org;

  /** Path to the project source directory */
  projectSourcePath: string;

  /** Whether to assign permission sets */
  assignPermsets: boolean;

  /** UI service for user interactions */
  uiService: UIService;

  /** Results from previously executed steps */
  results: Map<string, SetupStepResult>;

  /** Configuration for individual steps */
  stepConfigs?: StepConfigMap;
}
