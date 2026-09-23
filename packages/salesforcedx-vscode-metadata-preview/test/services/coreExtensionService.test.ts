import * as vscode from 'vscode';
import { CoreExtensionService } from '../../src/services/coreExtensionService';

const getExtension = vscode.extensions.getExtension as jest.Mock;

const makeCoreService = () => ({
  initializeService: jest.fn(async () => {}),
  sendCommandEvent: jest.fn(),
  sendException: jest.fn(),
  isTelemetryExtensionConfigurationEnabled: jest.fn(() => true),
  sendExtensionActivationEvent: jest.fn(),
  sendExtensionDeactivationEvent: jest.fn()
});

const makeContext = () => ({ extension: { packageJSON: { name: 'salesforcedx-vscode-metadata-preview' } } }) as never;

const makeCoreExtension = (overrides: Record<string, unknown> = {}) => {
  const service = makeCoreService();
  const extension = {
    isActive: true,
    activate: jest.fn(async () => {}),
    exports: { services: { TelemetryService: { getInstance: jest.fn(() => service) } } },
    ...overrides
  };
  return { extension, service };
};

beforeEach(() => {
  jest.clearAllMocks();
  CoreExtensionService.reset();
  getExtension.mockReturnValue(undefined);
});

describe('CoreExtensionService', () => {
  it('getTelemetryService throws before loadDependencies succeeds', () => {
    expect(() => CoreExtensionService.getTelemetryService()).toThrow(/not initialized/i);
    expect(CoreExtensionService.isInitialized()).toBe(false);
  });

  it('throws a clear error when the Core extension is not found', async () => {
    getExtension.mockReturnValue(undefined);
    await expect(CoreExtensionService.loadDependencies(makeContext())).rejects.toThrow(/not found/i);
  });

  it('throws when the Core API is missing services.TelemetryService.getInstance()', async () => {
    getExtension.mockReturnValue({ isActive: true, exports: { services: {} } });
    await expect(CoreExtensionService.loadDependencies(makeContext())).rejects.toThrow(/outdated or incompatible/i);
  });

  it('initializes the telemetry service on the happy path', async () => {
    const { extension, service } = makeCoreExtension();
    getExtension.mockReturnValue(extension);

    await CoreExtensionService.loadDependencies(makeContext());

    expect(extension.exports.services.TelemetryService.getInstance).toHaveBeenCalledWith(
      'salesforcedx-vscode-metadata-preview'
    );
    expect(service.initializeService).toHaveBeenCalledTimes(1);
    expect(CoreExtensionService.isInitialized()).toBe(true);
    expect(CoreExtensionService.getTelemetryService()).toBe(service);
  });

  it('activates the Core extension when it is not yet active', async () => {
    const { extension } = makeCoreExtension({ isActive: false });
    getExtension.mockReturnValue(extension);

    await CoreExtensionService.loadDependencies(makeContext());

    expect(extension.activate).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: a second load is a no-op', async () => {
    const { extension } = makeCoreExtension();
    getExtension.mockReturnValue(extension);

    await CoreExtensionService.loadDependencies(makeContext());
    await CoreExtensionService.loadDependencies(makeContext());

    expect(getExtension).toHaveBeenCalledTimes(1);
  });

  it('reset() clears initialization state', async () => {
    const { extension } = makeCoreExtension();
    getExtension.mockReturnValue(extension);
    await CoreExtensionService.loadDependencies(makeContext());
    expect(CoreExtensionService.isInitialized()).toBe(true);

    CoreExtensionService.reset();

    expect(CoreExtensionService.isInitialized()).toBe(false);
    expect(() => CoreExtensionService.getTelemetryService()).toThrow(/not initialized/i);
  });

  it('does not throw when a diagnostic logger lacks methods', async () => {
    CoreExtensionService.setLogger({} as never);
    const { extension } = makeCoreExtension();
    getExtension.mockReturnValue(extension);

    await expect(CoreExtensionService.loadDependencies(makeContext())).resolves.toBeUndefined();
  });
});
