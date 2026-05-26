import { SetupStepStrategy } from './contracts/setupStep';
import { ILogger } from '../../sdk';

/**
 * Registry for managing preview org setup steps
 */
export class SetupStepRegistry {
  private steps: Map<string, SetupStepStrategy> = new Map();
  private stepOrder: string[] = [];
  private readonly logger: ILogger;

  constructor(logger: ILogger) {
    this.logger = logger;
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

    // Add to order if not already present
    if (!this.stepOrder.includes(step.name)) {
      this.stepOrder.push(step.name);
    }

    this.logger.debug(`Registered setup step: ${step.name}`);
  }

  /**
   * Unregister a setup step strategy
   * @param stepName - The name of the step to unregister
   * @returns true if the step was unregistered, false if it wasn't found
   */
  unregister(stepName: string): boolean {
    const removed = this.steps.delete(stepName);
    if (removed) {
      this.stepOrder = this.stepOrder.filter(name => name !== stepName);
      this.logger.debug(`Unregistered setup step: ${stepName}`);
    }
    return removed;
  }

  /**
   * Get a specific step by name
   * @param stepName - The name of the step to retrieve
   * @returns The step strategy or undefined if not found
   */
  getStep(stepName: string): SetupStepStrategy | undefined {
    return this.steps.get(stepName);
  }

  /**
   * Get all registered steps in registration order
   * @returns Array of registered step strategies
   */
  getSteps(): SetupStepStrategy[] {
    return this.stepOrder
      .map(name => this.steps.get(name))
      .filter((step): step is SetupStepStrategy => step !== undefined);
  }

  /**
   * Clear all registered steps
   */
  clear(): void {
    this.steps.clear();
    this.stepOrder = [];
    this.logger.debug('Cleared all setup steps');
  }

  /**
   * Get the number of registered steps
   */
  get size(): number {
    return this.steps.size;
  }
}
