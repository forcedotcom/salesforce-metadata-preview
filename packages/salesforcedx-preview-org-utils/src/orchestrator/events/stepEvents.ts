import { SetupContext, SetupStepResult } from '../contracts/setupContext';

/**
 * Types of events emitted during step execution
 */
export enum StepEventType {
  STEP_STARTING = 'step:starting',
  STEP_COMPLETED = 'step:completed',
  STEP_FAILED = 'step:failed',
  STEP_SKIPPED = 'step:skipped',
  STEP_PROGRESS = 'step:progress'
}

/**
 * Event emitted during step lifecycle
 */
export interface StepEvent {
  /** Type of event */
  type: StepEventType;

  /** Name of the step */
  stepName: string;

  /** Timestamp when event occurred */
  timestamp: number;

  /** Setup context (optional for privacy) */
  context?: SetupContext;

  /** Step execution result (for completed/failed events) */
  result?: SetupStepResult;

  /** Additional event data */
  data?: any;
}

/**
 * Handler function for step events
 */
export type StepEventHandler = (event: StepEvent) => void | Promise<void>;
