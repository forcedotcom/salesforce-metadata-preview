import { ILogger } from '../../../sdk/logger';
import { SetupStepStrategy } from '../contracts/setupStep';
import { SetupContext, SetupStepResult } from '../contracts/setupContext';
import { BaseStepConfig, DEFAULT_STEP_TIMEOUT } from '../contracts/setupStepConfig';
import { formatTimeout, messageOf } from '../../utils/utils';

/** How a best-effort step went. It never changes `success`. */
export type BestEffortOutcome = 'succeeded' | 'partial' | 'failed' | 'skipped';

/**
 * Base class for setup steps that provides common functionality
 */
export abstract class BaseSetupStep implements SetupStepStrategy {
  abstract readonly name: string;
  /** Tag used to `child()` the engine-scoped logger off `context.logger`. */
  protected readonly loggerName: string;
  protected readonly config: BaseStepConfig;

  constructor(loggerName?: string, config?: BaseStepConfig) {
    this.loggerName = loggerName || 'BaseSetupStep';
    this.config = {
      enabled: true,
      maxRetries: 0,
      timeout: DEFAULT_STEP_TIMEOUT,
      ...config
    };
  }

  /** Resolve this step's tagged logger from the engine-scoped context logger. */
  protected log(context: SetupContext): ILogger {
    return context.logger.child(this.loggerName);
  }

  abstract shouldExecute(context: SetupContext): boolean | Promise<boolean>;

  /**
   * Template method that orchestrates step execution
   */
  async execute(context: SetupContext): Promise<SetupStepResult> {
    const log = this.log(context);

    // Check if step is enabled
    if (this.config.enabled === false) {
      log.info(`Step '${this.name}' is disabled`);
      return this.createSuccessResult('Step skipped (disabled)');
    }

    log.info(`Starting step: ${this.name}`);
    const startTime = Date.now();

    try {
      // Pre-execution hook
      await this.beforeExecute(context);

      // Execute with retry logic
      const result = await this.executeWithRetry(context);

      // Post-execution hook
      await this.afterExecute(context, result);

      const duration = Date.now() - startTime;
      log.info(`Step '${this.name}' completed in ${duration}ms`);

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      return this.handleError(error, context, duration);
    }
  }

  /**
   * Whether a given error should trigger a retry. Defaults to `false` so steps
   * that don't opt in (e.g. DeployMetadata, AssignPermissions) keep their
   * fail-fast behavior even when `maxRetries > 0`. Subclasses override this to
   * retry only the transient errors they understand.
   */
  protected isRetryable(_error: unknown): boolean {
    return false;
  }

  /**
   * Execute with retry logic. A retry only happens when attempts remain AND
   * {@link isRetryable} returns true for the error; otherwise the error is
   * rethrown immediately (so non-retryable failures fail fast). The backoff
   * sleep runs here — outside {@link executeWithTimeout} — so it does NOT
   * consume the per-attempt timeout budget.
   */
  private async executeWithRetry(context: SetupContext): Promise<SetupStepResult> {
    const log = this.log(context);
    const maxRetries = this.config.maxRetries || 0;
    const baseDelayMs = this.config.retryDelayMs ?? 1000;
    const maxDelayMs = this.config.maxRetryDelayMs ?? 10000;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        log.info(`Retry attempt ${attempt}/${maxRetries} for step: ${this.name}`);
        // Exponential backoff from the configured base delay, capped.
        const delayMs = Math.min(baseDelayMs * Math.pow(2, attempt - 1), maxDelayMs);
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }

      try {
        return await this.executeWithTimeout(context);
      } catch (error) {
        // Fail fast unless attempts remain AND the error is retryable. This
        // makes eligibility/precondition errors surface immediately even when
        // `maxRetries > 0`.
        if (attempt < maxRetries && this.isRetryable(error)) {
          log.warn(`Step '${this.name}' failed with a retryable error, will retry`, { attempt, error });
          continue;
        }
        throw error;
      }
    }

    // Unreachable: the loop either returns a result or throws above.
    throw new Error(`Step '${this.name}' exhausted retries without a result`);
  }

  /**
   * Execute with timeout if configured
   */
  private async executeWithTimeout(context: SetupContext): Promise<SetupStepResult> {
    const stepConfig = this.getStepConfig(context);
    const timeout = stepConfig?.timeout ?? this.config.timeout;

    if (!timeout) {
      return await this.doExecute(context);
    }

    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.doExecute(context),
        new Promise<SetupStepResult>((_, reject) => {
          timer = setTimeout(() => {
            this.onTimeout(context);
            reject(new Error(`Timed out after ${formatTimeout(timeout)}`));
          }, timeout);
          timer.unref();
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Hook called when the step timeout fires, so a step can stop its work. Default: nothing. */
  protected onTimeout(_context: SetupContext): void {
    // Default: do nothing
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
   * Centralized error handling. Logs the failure and returns the failure result
   * carrying the human-usable message; it does NOT surface a toast. Failure
   * surfacing is centralized in the engine (gated on the host's
   * `rendersPreviewFailures` capability) so a failure is surfaced exactly once
   * and hosts that render failures in-panel can opt out.
   */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const errorMessage = messageOf(error);
    const fullMessage = `Step '${this.name}' failed: ${errorMessage}`;

    this.log(context).error(fullMessage, { error, duration });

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
   * Helper for best-effort steps: the step never fails the pipeline
   * (`success: true`) but reports how it went in `data.outcome`. `data` should
   * carry counters (e.g. `{ succeeded, failed }`); `caveats` become `detail`.
   */
  protected createBestEffortResult(
    outcome: BestEffortOutcome,
    message: string,
    data: Record<string, unknown> = {},
    caveats?: string[]
  ): SetupStepResult {
    return { success: true, message, data: { ...data, outcome }, detail: caveats };
  }

  /**
   * Helper to create failure result. `detail` carries an optional formatted,
   * display-safe diagnostic chain (e.g. a deploy component-failure summary, one
   * entry per failing component) and `fixable` marks a user-code error an agent
   * can repair; both default to unset so steps without actionable detail omit them.
   */
  protected createFailureResult(
    message: string,
    error?: unknown,
    detail?: string[],
    fixable?: boolean
  ): SetupStepResult {
    return {
      success: false,
      message,
      error,
      detail,
      fixable
    };
  }

  /**
   * Helper for required connection + record validation. Most steps need both
   * (connection to talk to the org, record so they can update pipeline flags
   * back through storage).
   */
  protected requireConnection(context: SetupContext): SetupStepResult | null {
    if (!context.connection || !context.record) {
      return this.createFailureResult(`Step '${this.name}' requires a connection`);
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
