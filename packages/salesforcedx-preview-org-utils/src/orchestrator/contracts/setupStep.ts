import { SetupContext, SetupStepResult } from './setupContext';

/**
 * Strategy interface for preview org setup steps
 */
export interface SetupStepStrategy {
  /** Unique name identifier for the step */
  readonly name: string;

  /**
   * Determine if this step should execute based on the current context
   * @param context - The current setup context
   * @returns true if the step should execute, false otherwise (can be async)
   */
  shouldExecute(context: SetupContext): boolean | Promise<boolean>;

  /**
   * Execute the setup step
   * @param context - The current setup context
   * @returns Result of the step execution
   */
  execute(context: SetupContext): Promise<SetupStepResult>;
}
