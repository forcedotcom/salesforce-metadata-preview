import { SetupStepStrategy } from './contracts/setupStep';
import { ILogger } from '../../sdk/logger';

/**
 * Registry for managing preview org setup steps
 */
export class SetupStepRegistry {
  private steps: Map<string, SetupStepStrategy> = new Map();
  private readonly logger: ILogger;

  constructor(logger: ILogger) {
    this.logger = logger.child('SetupStepRegistry');
  }

  /**
   * Register a setup step strategy
   * @param step - The step strategy to register
   */
  register(step: SetupStepStrategy): void {
    if (this.steps.has(step.name)) {
      this.logger.warn(`Step '${step.name}' is already registered. Overwriting.`);
    }

    this.steps.set(step.name, step);

    this.logger.debug(`Registered setup step: ${step.name}`);
  }

  /**
   * Get all registered steps in registration order. `Map` preserves insertion
   * order in JavaScript, so iterating values is sufficient.
   * @returns Array of registered step strategies
   */
  getSteps(): SetupStepStrategy[] {
    return Array.from(this.steps.values());
  }

  /**
   * Clear all registered steps. Used by tests that drive the orchestrator's
   * registry (which is owned by the orchestrator, so callers can't construct
   * a fresh registry).
   */
  clear(): void {
    this.steps.clear();
    this.logger.debug('Cleared all setup steps');
  }
}
