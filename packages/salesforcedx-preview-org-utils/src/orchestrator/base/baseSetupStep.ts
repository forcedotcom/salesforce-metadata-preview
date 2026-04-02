import { Logger } from '@salesforce/salesforcedx-preview-core';
import { SetupStepStrategy } from '../contracts/setupStep';
import { SetupContext, SetupStepResult } from '../contracts/setupContext';
import { BaseStepConfig, DEFAULT_STEP_TIMEOUT } from '../contracts/setupStepConfig';
import { formatTimeout } from '../../utils/utils';

/**
 * Base class for setup steps that provides common functionality
 */
export abstract class BaseSetupStep implements SetupStepStrategy {
  abstract readonly name: string;
  protected readonly logger: Logger;
  protected readonly config: BaseStepConfig;

  constructor(loggerName?: string, config?: BaseStepConfig) {
    this.logger = new Logger(loggerName || 'BaseSetupStep');
    this.config = {
      enabled: true,
      maxRetries: 0,
      timeout: DEFAULT_STEP_TIMEOUT,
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
      return this.createSuccessResult('Step skipped (disabled)');
    }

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
        return await this.executeWithTimeout(context);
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
   * Execute with timeout if configured
   */
  private async executeWithTimeout(context: SetupContext): Promise<SetupStepResult> {
    // Get timeout from step config or context
    const stepConfig = this.getStepConfig(context);
    const timeout = stepConfig?.timeout ?? this.config.timeout;

    // If no timeout configured, execute normally
    if (!timeout) {
      return await this.doExecute(context);
    }

    // Race the execution against a timeout
    return await Promise.race([
      this.doExecute(context),
      new Promise<SetupStepResult>((_, reject) => {
        setTimeout(() => {
          reject(new Error(`Timed out after ${formatTimeout(timeout)}`));
        }, timeout);
      })
    ]);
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

    return this.createFailureResult(errorMessage, error);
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
