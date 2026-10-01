import {
  TelemetrySpan,
  type ILogger,
  type ITelemetry,
  type ITelemetrySpan,
  type TelemetryMeasurements,
  type TelemetryProperties
} from '@salesforce/metadata-preview-core';
import { CoreExtensionService } from '../services/coreExtensionService';
import { coerceErrorMessage, sanitizeMessage, sanitizeProperties } from './sanitize';

interface VSCodeTelemetryProviderOptions {
  defaultProps?: TelemetryProperties;
  logger?: ILogger;
}

/**
 * VS Code implementation of {@link ITelemetry}. Delegates all publishing to the
 * Salesforce Core extension's `TelemetryService` (brokered by
 * {@link CoreExtensionService}); this repo bundles no telemetry SDK.
 *
 * Contract: **every method is best-effort and MUST NOT throw** — a telemetry
 * bug can never break a preview. Before Core is loaded (or if the user has
 * opted out), `getTelemetryService()` throws and each call quietly no-ops.
 *
 * PII discipline: outcome/lifecycle events carry low-cardinality
 * enums/booleans/codes, numeric measurements, and a small set of deliberate
 * non-personal identifiers for support triage — a SHA-256 `projectId` (a
 * {@link VSCodeTelemetryProviderOptions.defaultProps} default merged into every
 * command event, so it rides {@link sendEvent} and every span event) and
 * Salesforce org IDs on the events that have an org in scope. None is a
 * username, url, email, or path. The free-text path ({@link sendException}) is
 * the exception: its raw exception record carries only the sanitized message
 * (no `defaultProps`, hence no `projectId` on the exceptions table row); the
 * identifiers ride its `.context` companion event instead, which merges
 * `defaultProps` and sanitizes every value.
 */
export class VSCodeTelemetryProvider implements ITelemetry {
  private readonly defaultProps: TelemetryProperties;
  private readonly logger: ILogger | undefined;

  constructor(options: VSCodeTelemetryProviderOptions = {}) {
    this.defaultProps = options.defaultProps ?? {};
    this.logger = options.logger;
  }

  sendEvent(eventName: string, properties?: TelemetryProperties, measurements?: TelemetryMeasurements): void {
    try {
      const telemetryService = CoreExtensionService.getTelemetryService();
      const mergedProps = { ...this.defaultProps, ...properties };

      // `?.debug?.` so a logger missing the method (e.g. a bare test stub) can't
      // turn a diagnostic line into a thrown error inside a never-throw method.
      this.logger?.debug?.('[Telemetry] sendEvent:', eventName, mergedProps, measurements);

      telemetryService.sendCommandEvent(eventName, undefined, mergedProps, measurements);
    } catch (error) {
      this.logger?.warn?.('[Telemetry] sendEvent error:', error);
      // Telemetry must never break functionality.
    }
  }

  sendException(exceptionName: string, error: unknown, properties?: TelemetryProperties): void {
    try {
      const telemetryService = CoreExtensionService.getTelemetryService();
      const message = sanitizeMessage(coerceErrorMessage(error));
      // Core's sendException takes only (name, message); the sanitized message
      // is the only free-text we ever send.
      telemetryService.sendException(exceptionName, message);

      // Attach non-PII context as a companion event: the error's TYPE (its class
      // name — e.g. `TypeError`, never user data) plus any caller-supplied
      // properties. Everything is sanitized too (defense in depth) — the sister
      // repo re-sent these verbatim. Gated on caller context so a bare
      // sendException stays a single event; every real call site passes context.
      if (properties && Object.keys(properties).length > 0) {
        const errorType = error instanceof Error ? error.constructor.name : typeof error;
        telemetryService.sendCommandEvent(
          `${exceptionName}.context`,
          undefined,
          sanitizeProperties({ ...this.defaultProps, errorType, ...properties }),
          undefined
        );
      }
    } catch (err) {
      this.logger?.warn?.('[Telemetry] sendException error:', err);
      // Telemetry must never break functionality.
    }
  }

  startSpan(name: string, properties?: TelemetryProperties): ITelemetrySpan {
    const mergedProperties = { ...this.defaultProps, ...properties };
    return new TelemetrySpan(name, this, mergedProperties);
  }

  async withSpan<T>(
    name: string,
    fn: (span: ITelemetrySpan) => Promise<T>,
    properties?: TelemetryProperties
  ): Promise<T> {
    const span = this.startSpan(name, properties);
    try {
      const result = await fn(span);
      span.end();
      return result;
    } catch (error) {
      span.recordError(error);
      span.end();
      throw error;
    }
  }

  createChild(defaultProperties: TelemetryProperties): ITelemetry {
    return new VSCodeTelemetryProvider({
      defaultProps: { ...this.defaultProps, ...defaultProperties },
      logger: this.logger
    });
  }

  isTelemetryEnabled(): boolean {
    try {
      const telemetryService = CoreExtensionService.getTelemetryService();
      const enabled = telemetryService.isTelemetryExtensionConfigurationEnabled();
      this.logger?.debug?.('[Telemetry] isTelemetryEnabled:', enabled);
      return enabled;
    } catch (error) {
      this.logger?.warn?.('[Telemetry] isTelemetryEnabled error:', error);
      // Fail closed: if Core can't tell us, assume disabled.
      return false;
    }
  }

  async dispose(): Promise<void> {
    // No-op: Core owns the telemetry service lifecycle.
  }
}
