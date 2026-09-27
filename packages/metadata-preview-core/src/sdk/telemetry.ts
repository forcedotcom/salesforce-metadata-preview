/**
 * Host-agnostic telemetry contract. Mirrors the `ILogger` / `IUIService`
 * pattern: the INTERFACE lives here in the core SDK (dependency inversion —
 * core owns the contract), while the concrete, publishing implementation lives
 * in the host (the VS Code extension's `VSCodeTelemetryProvider`).
 *
 * The core pipeline emits low-cardinality events through this seam today: one
 * `preview.setupStep` per executed setup step (name, status, durationMs) plus a
 * `preview.deployScale` size bucket for the deploy (see {@link CoreTelemetryEvent}).
 * Richer per-stage spans (finer org-provision / deploy / permset timing) can be
 * layered on later as a non-breaking follow-up. Non-VS-Code hosts (and disabled
 * telemetry) get the safe {@link NoOpTelemetry} default.
 *
 * Telemetry is for structured, LOW-CARDINALITY events and numeric
 * measurements. Implementations MUST be best-effort and MUST NOT throw.
 */

/** Low-cardinality string dimensions. Never put identifying free-text here. */
export type TelemetryProperties = Record<string, string>;
/** Numeric metrics (timings, counts). */
export type TelemetryMeasurements = Record<string, number>;

/**
 * A unit of work whose duration is tracked from creation to {@link end}.
 *
 * ```typescript
 * const span = telemetry.startSpan('deploy');
 * try {
 *   span.setAttribute('pluginId', 'salesforce.flow');
 *   // ... do work ...
 *   span.end(); // records success + durationMs
 * } catch (error) {
 *   span.recordError(error);
 *   span.end(); // records error + durationMs
 *   throw error;
 * }
 * ```
 */
export interface ITelemetrySpan {
  /**
   * Set an attribute (coerced to string). Calls AFTER {@link end} are silently
   * dropped (the span has already emitted), so set attributes before ending.
   */
  setAttribute(key: string, value: string | number | boolean): void;
  /** Mark the span as errored and capture (sanitized) error details. Dropped after {@link end}. */
  recordError(error: unknown): void;
  /** End the span and emit it. Calling more than once is a no-op. */
  end(): void;
}

/**
 * Platform-agnostic telemetry interface. Implementations MUST be best-effort
 * and MUST NOT throw.
 */
export interface ITelemetry {
  /** Send a telemetry event with optional string dimensions and numeric metrics. */
  sendEvent(eventName: string, properties?: TelemetryProperties, measurements?: TelemetryMeasurements): void;
  /** Send an exception/error event (the implementation sanitizes the message). */
  sendException(exceptionName: string, error: unknown, properties?: TelemetryProperties): void;
  /** Start a duration-tracking span; always {@link ITelemetrySpan.end} it. */
  startSpan(name: string, properties?: TelemetryProperties): ITelemetrySpan;
  /** Run `fn` inside a span, ending it (and recording errors) automatically. */
  withSpan<T>(name: string, fn: (span: ITelemetrySpan) => Promise<T>, properties?: TelemetryProperties): Promise<T>;
  /** Derive a child instance that stamps `defaultProperties` on every event. */
  createChild(defaultProperties: TelemetryProperties): ITelemetry;
  /** Whether telemetry is enabled (best-effort). */
  isTelemetryEnabled(): boolean;
  /** Release resources on shutdown. */
  dispose(): Promise<void>;
}

/**
 * Default {@link ITelemetrySpan}: tracks duration and emits on {@link end}.
 */
export class TelemetrySpan implements ITelemetrySpan {
  private readonly startTime = Date.now();
  private readonly properties: TelemetryProperties;
  private ended = false;
  private errorRecorded = false;

  constructor(
    private readonly name: string,
    private readonly telemetry: ITelemetry,
    initialProperties: TelemetryProperties = {}
  ) {
    this.properties = { ...initialProperties };
  }

  setAttribute(key: string, value: string | number | boolean): void {
    if (this.ended) {
      return;
    }
    this.properties[key] = String(value);
  }

  recordError(error: unknown): void {
    if (this.ended) {
      return;
    }
    this.errorRecorded = true;

    if (error instanceof Error) {
      this.properties.errorType = error.name;
    } else {
      this.properties.errorType = typeof error;
    }
  }

  end(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;

    const durationMs = Date.now() - this.startTime;
    this.properties.status = this.errorRecorded ? 'error' : 'success';

    this.telemetry.sendEvent(this.name, this.properties, { durationMs });
  }
}

/** No-op span for when telemetry is disabled. */
export class NoOpTelemetrySpan implements ITelemetrySpan {
  setAttribute(_key: string, _value: string | number | boolean): void {
    // no-op
  }

  recordError(_error: unknown): void {
    // no-op
  }

  end(): void {
    // no-op
  }
}

/**
 * No-op telemetry for hosts that provide none (or when telemetry is disabled).
 * Still runs the {@link withSpan} callback so control flow is unchanged.
 */
export class NoOpTelemetry implements ITelemetry {
  sendEvent(_eventName: string, _properties?: TelemetryProperties, _measurements?: TelemetryMeasurements): void {
    // no-op
  }

  sendException(_exceptionName: string, _error: unknown, _properties?: TelemetryProperties): void {
    // no-op
  }

  startSpan(_name: string, _properties?: TelemetryProperties): ITelemetrySpan {
    return new NoOpTelemetrySpan();
  }

  async withSpan<T>(
    _name: string,
    fn: (span: ITelemetrySpan) => Promise<T>,
    _properties?: TelemetryProperties
  ): Promise<T> {
    return fn(new NoOpTelemetrySpan());
  }

  createChild(_defaultProperties: TelemetryProperties): ITelemetry {
    // Return a fresh instance (not `this`) so a future stateful field on
    // NoOpTelemetry can't leak from a child back onto the parent — mirrors
    // VSCodeTelemetryProvider.createChild.
    return new NoOpTelemetry();
  }

  isTelemetryEnabled(): boolean {
    return false;
  }

  async dispose(): Promise<void> {
    // no-op
  }
}
