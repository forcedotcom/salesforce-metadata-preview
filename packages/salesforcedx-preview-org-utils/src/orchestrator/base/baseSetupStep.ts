import { Logger } from '@salesforce/salesforcedx-preview-core';
import { SetupStepStrategy } from '../contracts/setupStep';
import { SetupContext, SetupStepResult } from '../contracts/setupContext';
import { StepEventEmitter } from '../events/stepEventEmitter';
import { StepEventType } from '../events/stepEvents';
import { BaseStepConfig } from '../contracts/setupStepConfig';

/**
 * Base class for setup steps that provides common functionality
 */
export abstract class BaseSetupStep implements SetupStepStrategy {
  abstract readonly name: string;
  protected readonly logger: Logger;
  protected readonly eventEmitter?: StepEventEmitter;
  protected readonly config: BaseStepConfig;

  constructor(loggerName?: string, eventEmitter?: StepEventEmitter, config?: BaseStepConfig) {
    this.logger = new Logger(loggerName || 'BaseSetupStep');
    this.eventEmitter = eventEmitter;
    this.config = {
      enabled: true,
      maxRetries: 0,
      ...config
    };
  }

  abstract shouldExecute(context: SetupContext): boolean | Promise<boolean>;

  /**
   * Template method that orchestrates step execution
   */
  async execute(context: SetupContext): Promise<SetupStepResult> {
    // Check if step is enabled
    if (this.config.enabled === false) {
      this.logger.info(`Step '${this.name}' is disabled`);
      await this.emitEvent({
        type: StepEventType.STEP_SKIPPED,
        stepName: this.name,
        timestamp: Date.now(),
        context
      });
      return this.createSuccessResult('Step skipped (disabled)');
    }

    // Emit starting event
    await this.emitEvent({
      type: StepEventType.STEP_STARTING,
      stepName: this.name,
      timestamp: Date.now(),
      context
    });

    this.logger.info(`Starting step: ${this.name}`);
    const startTime = Date.now();

    try {
      // Pre-execution hook
      await this.beforeExecute(context);

      // Execute with retry logic
      const result = await this.executeWithRetry(context);

      // Post-execution hook
      await this.afterExecute(context, result);

      const duration = Date.now() - startTime;
      this.logger.info(`Step '${this.name}' completed in ${duration}ms`);

      // Emit completed event
      await this.emitEvent({
        type: StepEventType.STEP_COMPLETED,
        stepName: this.name,
        timestamp: Date.now(),
        context,
        result,
        data: { duration }
      });

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      return this.handleError(error, context, duration);
    }
  }

  /**
   * Execute with retry logic
   */
  private async executeWithRetry(context: SetupContext): Promise<SetupStepResult> {
    const maxRetries = this.config.maxRetries || 0;
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        this.logger.info(`Retry attempt ${attempt}/${maxRetries} for step: ${this.name}`);
        // Exponential backoff: 1s, 2s, 4s, 8s...
        const delayMs = Math.min(1000 * Math.pow(2, attempt - 1), 10000);
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }

      try {
        return await this.doExecute(context);
      } catch (error) {
        lastError = error;
        if (attempt < maxRetries) {
          this.logger.warn(`Step '${this.name}' failed, will retry`, { attempt, error });
        }
      }
    }

    // All retries exhausted
    throw lastError;
  }

  /**
   * Actual step implementation - subclasses must implement this
   */
  protected abstract doExecute(context: SetupContext): Promise<SetupStepResult>;

  /**
   * Hook called before execution - override if needed
   */
  protected async beforeExecute(context: SetupContext): Promise<void> {
    // Default: do nothing
  }

  /**
   * Hook called after successful execution - override if needed
   */
  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    // Default: do nothing
  }

  /**
   * Centralized error handling
   */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const fullMessage = `Step '${this.name}' failed: ${errorMessage}`;

    this.logger.error(fullMessage, { error, duration });
    context.uiService.showError(fullMessage);

    // Emit failed event
    const result = this.createFailureResult(errorMessage, error);
    this.emitEvent({
      type: StepEventType.STEP_FAILED,
      stepName: this.name,
      timestamp: Date.now(),
      context,
      result,
      data: { duration, error }
    }).catch(err => this.logger.error('Failed to emit error event', err));

    return result;
  }

  /**
   * Emit a step event
   */
  protected async emitEvent(event: any): Promise<void> {
    if (this.eventEmitter) {
      try {
        await this.eventEmitter.emit(event);
      } catch (error) {
        this.logger.error('Failed to emit event', error);
      }
    }
  }

  /**
   * Emit progress update during step execution
   */
  protected async emitProgress(message: string, progress: number, data?: any): Promise<void> {
    await this.emitEvent({
      type: StepEventType.STEP_PROGRESS,
      stepName: this.name,
      timestamp: Date.now(),
      data: { message, progress, ...data }
    });
  }

  /**
   * Helper to create success result
   */
  protected createSuccessResult(message: string, data?: any): SetupStepResult {
    return {
      success: true,
      message,
      data
    };
  }

  /**
   * Helper to create failure result
   */
  protected createFailureResult(message: string, error?: unknown): SetupStepResult {
    return {
      success: false,
      message,
      error
    };
  }

  /**
   * Helper for required org validation
   */
  protected requireOrg(context: SetupContext): SetupStepResult | null {
    if (!context.org) {
      return this.createFailureResult(`Step '${this.name}' requires an org`);
    }
    return null;
  }

  /**
   * Get step-specific configuration from context
   */
  protected getStepConfig<T extends BaseStepConfig>(context: SetupContext): T | undefined {
    return context.stepConfigs?.[this.name] as T;
  }

  /**
   * Merge default config with context config
   */
  protected mergeConfig<T extends BaseStepConfig>(defaultConfig: T, context: SetupContext): T {
    const contextConfig = this.getStepConfig<T>(context);
    return {
      ...defaultConfig,
      ...contextConfig
    };
  }
}
