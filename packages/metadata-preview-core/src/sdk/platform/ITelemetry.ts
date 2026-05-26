/**
 * Telemetry abstraction.
 *
 * Allows the framework to emit analytics events without depending
 * on a specific telemetry implementation.
 */
export interface ITelemetry {
  /**
   * Send a telemetry event.
   * @param eventName Name of the event
   * @param properties Event properties (dimensions)
   * @param measurements Event measurements (metrics)
   */
  sendEvent(eventName: string, properties?: Record<string, string>, measurements?: Record<string, number>): void;

  /**
   * Send an error telemetry event.
   * @param error Error object
   * @param properties Additional context
   */
  sendError(error: Error, properties?: Record<string, string>): void;

  /**
   * Start tracking an operation duration.
   * @param operationName Name of the operation
   * @returns A function to call when the operation completes
   */
  startOperation(operationName: string): () => void;
}
