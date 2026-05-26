import { ITelemetry } from '@salesforce/metadata-preview-core';

/**
 * VS Code implementation of ITelemetry.
 *
 * This is a placeholder implementation. In a production environment,
 * this would integrate with the Salesforce Extensions telemetry service.
 */
export class VSCodeTelemetry implements ITelemetry {
  sendEvent(_eventName: string, _properties?: Record<string, string>, _measurements?: Record<string, number>): void {
    // TODO: Integrate with @salesforce/vscode-service-provider or telemetry library
    // Telemetry not yet implemented - awaiting integration with official telemetry service
  }

  sendError(_error: Error, _properties?: Record<string, string>): void {
    // TODO: Integrate with @salesforce/vscode-service-provider or telemetry library
    // Telemetry not yet implemented - awaiting integration with official telemetry service
  }

  startOperation(operationName: string): () => void {
    const startTime = Date.now();

    return () => {
      const duration = Date.now() - startTime;
      this.sendEvent(operationName, undefined, { duration });
    };
  }
}
