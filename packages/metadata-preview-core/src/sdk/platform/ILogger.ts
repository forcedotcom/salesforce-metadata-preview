/**
 * Logging abstraction.
 *
 * Allows the framework to emit structured logs without depending
 * on a specific logging implementation.
 */
export interface ILogger {
  /**
   * Log a debug message.
   * @param message Message to log
   * @param context Optional structured context
   */
  debug(message: string, context?: Record<string, unknown>): void;

  /**
   * Log an info message.
   * @param message Message to log
   * @param context Optional structured context
   */
  info(message: string, context?: Record<string, unknown>): void;

  /**
   * Log a warning message.
   * @param message Message to log
   * @param context Optional structured context
   */
  warn(message: string, context?: Record<string, unknown>): void;

  /**
   * Log an error message.
   * @param message Message to log
   * @param error Optional error object
   * @param context Optional structured context
   */
  error(message: string, error?: Error, context?: Record<string, unknown>): void;
}
