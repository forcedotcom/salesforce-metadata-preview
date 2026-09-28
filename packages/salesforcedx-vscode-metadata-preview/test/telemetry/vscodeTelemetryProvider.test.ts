jest.mock('../../src/services/coreExtensionService', () => ({
  CoreExtensionService: {
    getTelemetryService: jest.fn()
  }
}));

import { CoreExtensionService } from '../../src/services/coreExtensionService';
import { VSCodeTelemetryProvider } from '../../src/telemetry/vscodeTelemetryProvider';

const getTelemetryService = CoreExtensionService.getTelemetryService as jest.Mock;

const makeService = () => ({
  sendCommandEvent: jest.fn(),
  sendException: jest.fn(),
  isTelemetryExtensionConfigurationEnabled: jest.fn(() => true)
});

// A logger missing every method — mirrors the bare `{}` VSCodeLogger stub the
// extension test harness produces. The provider must not turn a diagnostic
// call into a throw.
const bareLogger = {} as never;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('VSCodeTelemetryProvider.sendEvent', () => {
  it('forwards to sendCommandEvent with merged default + call-site props and measurements', () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider({ defaultProps: { ext: 'preview' } });

    provider.sendEvent('preview.completed', { status: 'ok' }, { durationMs: 1200 });

    expect(svc.sendCommandEvent).toHaveBeenCalledWith(
      'preview.completed',
      undefined,
      { ext: 'preview', status: 'ok' },
      { durationMs: 1200 }
    );
  });

  it('never throws and does not publish when Core is not initialized', () => {
    getTelemetryService.mockImplementation(() => {
      throw new Error('CoreExtensionService not initialized.');
    });
    const provider = new VSCodeTelemetryProvider();

    expect(() => provider.sendEvent('preview.requested', { hasFile: 'true' })).not.toThrow();
  });

  it('never throws even when the logger lacks methods', () => {
    getTelemetryService.mockImplementation(() => {
      throw new Error('boom');
    });
    const provider = new VSCodeTelemetryProvider({ logger: bareLogger });
    expect(() => provider.sendEvent('preview.requested')).not.toThrow();
  });
});

describe('VSCodeTelemetryProvider.sendException', () => {
  it('sanitizes the message and forwards (name, sanitizedMessage)', () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider();

    provider.sendException('preview.pipelineError', new Error('failed at /Users/Al Bee/x.cls'));

    expect(svc.sendException).toHaveBeenCalledTimes(1);
    const [name, message] = svc.sendException.mock.calls[0];
    expect(name).toBe('preview.pipelineError');
    expect(message).not.toContain('Al Bee');
    expect(message).not.toContain('x.cls');
    expect(message).toContain('[path]');
  });

  it('emits a sanitized companion .context event when properties are present', () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider({ defaultProps: { ext: 'preview' } });

    provider.sendException('preview.pipelineError', new Error('nope'), {
      phase: 'retry',
      leaked: '/Users/Al Bee/x.cls'
    });

    expect(svc.sendCommandEvent).toHaveBeenCalledTimes(1);
    const [name, hr, props, measurements] = svc.sendCommandEvent.mock.calls[0];
    expect(name).toBe('preview.pipelineError.context');
    expect(hr).toBeUndefined();
    expect(measurements).toBeUndefined();
    // Carries the error's TYPE (class name — non-PII) alongside the caller context.
    expect(props).toEqual(expect.objectContaining({ ext: 'preview', phase: 'retry', errorType: 'Error' }));
    expect(props.leaked).toContain('[path]');
    expect(props.leaked).not.toMatch(/Al Bee|x\.cls/);
  });

  it('derives errorType from a non-Error thrown value', () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider();

    provider.sendException('preview.pipelineError', 'a bare string', { phase: 'command' });

    const props = svc.sendCommandEvent.mock.calls[0][2];
    expect(props.errorType).toBe('string');
  });

  it('does not emit a companion event when there are no properties', () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider();

    provider.sendException('preview.pipelineError', new Error('nope'));

    expect(svc.sendCommandEvent).not.toHaveBeenCalled();
  });

  it('never throws when Core is unavailable or the error is exotic', () => {
    getTelemetryService.mockImplementation(() => {
      throw new Error('not initialized');
    });
    const provider = new VSCodeTelemetryProvider();
    expect(() => provider.sendException('x', { weird: true })).not.toThrow();
  });
});

describe('VSCodeTelemetryProvider.isTelemetryEnabled', () => {
  it('delegates to Core', () => {
    const svc = makeService();
    svc.isTelemetryExtensionConfigurationEnabled.mockReturnValue(true);
    getTelemetryService.mockReturnValue(svc);
    expect(new VSCodeTelemetryProvider().isTelemetryEnabled()).toBe(true);
  });

  it('fails closed (false) when Core throws', () => {
    getTelemetryService.mockImplementation(() => {
      throw new Error('not initialized');
    });
    expect(new VSCodeTelemetryProvider().isTelemetryEnabled()).toBe(false);
  });
});

describe('VSCodeTelemetryProvider.createChild', () => {
  it('stamps merged default properties on child events', () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const child = new VSCodeTelemetryProvider({ defaultProps: { ext: 'preview' } }).createChild({ scope: 'deploy' });

    child.sendEvent('e');

    expect(svc.sendCommandEvent).toHaveBeenCalledWith('e', undefined, { ext: 'preview', scope: 'deploy' }, undefined);
  });
});

describe('VSCodeTelemetryProvider.withSpan', () => {
  it('emits a success span with a numeric durationMs', async () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider();

    const result = await provider.withSpan('deploy', async () => 42);

    expect(result).toBe(42);
    expect(svc.sendCommandEvent).toHaveBeenCalledWith(
      'deploy',
      undefined,
      expect.objectContaining({ status: 'success' }),
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('records an error span and rethrows', async () => {
    const svc = makeService();
    getTelemetryService.mockReturnValue(svc);
    const provider = new VSCodeTelemetryProvider();

    await expect(
      provider.withSpan('deploy', async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    expect(svc.sendCommandEvent).toHaveBeenCalledWith(
      'deploy',
      undefined,
      expect.objectContaining({ status: 'error', errorType: 'Error' }),
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });
});
