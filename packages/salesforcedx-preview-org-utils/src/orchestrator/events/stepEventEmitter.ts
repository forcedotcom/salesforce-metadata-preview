import { Logger } from '@salesforce/salesforcedx-preview-core';
import { StepEvent, StepEventHandler, StepEventType } from './stepEvents';

const logger = new Logger('StepEventEmitter');

/**
 * Event emitter for step lifecycle events
 */
export class StepEventEmitter {
  private handlers: Map<StepEventType, StepEventHandler[]> = new Map();

  /**
   * Register an event handler
   * @param eventType - Type of event to listen for
   * @param handler - Handler function to execute
   */
  on(eventType: StepEventType, handler: StepEventHandler): void {
    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, []);
    }
    this.handlers.get(eventType)!.push(handler);
    logger.debug(`Registered handler for event: ${eventType}`);
  }

  /**
   * Unregister an event handler
   * @param eventType - Type of event
   * @param handler - Handler function to remove
   */
  off(eventType: StepEventType, handler: StepEventHandler): void {
    const handlers = this.handlers.get(eventType);
    if (handlers) {
      const index = handlers.indexOf(handler);
      if (index > -1) {
        handlers.splice(index, 1);
        logger.debug(`Unregistered handler for event: ${eventType}`);
      }
    }
  }

  /**
   * Emit an event to all registered handlers
   * @param event - Event to emit
   */
  async emit(event: StepEvent): Promise<void> {
    const handlers = this.handlers.get(event.type) || [];

    if (handlers.length === 0) {
      return;
    }

    logger.debug(`Emitting event: ${event.type} for step: ${event.stepName}`);

    // Execute all handlers in parallel
    await Promise.all(
      handlers.map(async handler => {
        try {
          await handler(event);
        } catch (error) {
          logger.error(`Error in event handler for ${event.type}`, error);
        }
      })
    );
  }

  /**
   * Remove all handlers for a specific event type
   * @param eventType - Type of event to clear
   */
  clearEventType(eventType: StepEventType): void {
    this.handlers.delete(eventType);
    logger.debug(`Cleared all handlers for event: ${eventType}`);
  }

  /**
   * Remove all registered handlers
   */
  clearAll(): void {
    this.handlers.clear();
    logger.debug('Cleared all event handlers');
  }

  /**
   * Get count of handlers for an event type
   * @param eventType - Type of event
   */
  getHandlerCount(eventType: StepEventType): number {
    return this.handlers.get(eventType)?.length || 0;
  }
}
