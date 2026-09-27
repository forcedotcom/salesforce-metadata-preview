import { ITelemetry, NoOpTelemetry, NoOpTelemetrySpan, TelemetrySpan } from '../../src/sdk/telemetry';

describe('TelemetrySpan', () => {
  // A minimal sink: TelemetrySpan only ever calls sendEvent on it.
  const createSink = (): { sink: ITelemetry; sendEvent: jest.Mock } => {
    const sendEvent = jest.fn();
    return { sink: { sendEvent } as unknown as ITelemetry, sendEvent };
  };

  it('emits once on end with status=success and a numeric durationMs', () => {
    const { sink, sendEvent } = createSink();
    const span = new TelemetrySpan('deploy', sink, { pluginId: 'salesforce.flow' });

    span.end();

    expect(sendEvent).toHaveBeenCalledTimes(1);
    expect(sendEvent).toHaveBeenCalledWith(
      'deploy',
      expect.objectContaining({ pluginId: 'salesforce.flow', status: 'success' }),
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('is idempotent: a second end does not emit again', () => {
    const { sink, sendEvent } = createSink();
    const span = new TelemetrySpan('deploy', sink);

    span.end();
    span.end();

    expect(sendEvent).toHaveBeenCalledTimes(1);
  });

  it('records an Error as status=error with errorType = the error name', () => {
    const { sink, sendEvent } = createSink();
    const span = new TelemetrySpan('deploy', sink);

    span.recordError(new TypeError('boom'));
    span.end();

    expect(sendEvent).toHaveBeenCalledWith(
      'deploy',
      expect.objectContaining({ status: 'error', errorType: 'TypeError' }),
      expect.anything()
    );
  });

  it('records a non-Error using its typeof as errorType', () => {
    const { sink, sendEvent } = createSink();
    const span = new TelemetrySpan('deploy', sink);

    span.recordError('a plain string');
    span.end();

    expect(sendEvent).toHaveBeenCalledWith(
      'deploy',
      expect.objectContaining({ status: 'error', errorType: 'string' }),
      expect.anything()
    );
  });

  it('drops setAttribute and recordError after end (the span already emitted)', () => {
    const { sink, sendEvent } = createSink();
    const span = new TelemetrySpan('deploy', sink);

    span.end();
    span.setAttribute('late', 'value');
    span.recordError(new Error('late'));

    expect(sendEvent).toHaveBeenCalledTimes(1);
    const [, properties] = sendEvent.mock.calls[0];
    expect(properties).not.toHaveProperty('late');
    expect(properties).not.toHaveProperty('errorType');
    expect(properties.status).toBe('success');
  });

  it('coerces a setAttribute value to a string', () => {
    const { sink, sendEvent } = createSink();
    const span = new TelemetrySpan('deploy', sink);

    span.setAttribute('count', 3);
    span.setAttribute('flag', true);
    span.end();

    const [, properties] = sendEvent.mock.calls[0];
    expect(properties.count).toBe('3');
    expect(properties.flag).toBe('true');
  });
});

describe('NoOpTelemetrySpan', () => {
  it('is inert: no method throws', () => {
    const span = new NoOpTelemetrySpan();
    expect(() => {
      span.setAttribute('k', 'v');
      span.recordError(new Error('x'));
      span.end();
    }).not.toThrow();
  });
});

describe('NoOpTelemetry', () => {
  it('sendEvent / sendException / dispose are inert', async () => {
    const telemetry = new NoOpTelemetry();
    expect(() => telemetry.sendEvent('e', { a: 'b' }, { n: 1 })).not.toThrow();
    expect(() => telemetry.sendException('e', new Error('x'), { a: 'b' })).not.toThrow();
    await expect(telemetry.dispose()).resolves.toBeUndefined();
  });

  it('reports telemetry disabled', () => {
    expect(new NoOpTelemetry().isTelemetryEnabled()).toBe(false);
  });

  it('startSpan returns a no-op span', () => {
    expect(new NoOpTelemetry().startSpan('s')).toBeInstanceOf(NoOpTelemetrySpan);
  });

  it('withSpan still RUNS the callback (control flow unchanged) and returns its value', async () => {
    const telemetry = new NoOpTelemetry();
    const result = await telemetry.withSpan('s', async span => {
      // The callback is handed a usable (no-op) span.
      span.setAttribute('k', 'v');
      return 'value';
    });
    expect(result).toBe('value');
  });

  it('createChild returns a FRESH NoOpTelemetry, not the same instance', () => {
    const parent = new NoOpTelemetry();
    const child = parent.createChild({ scope: 'child' });
    expect(child).toBeInstanceOf(NoOpTelemetry);
    expect(child).not.toBe(parent);
  });
});
