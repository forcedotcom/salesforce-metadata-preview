import { extensions, type ExtensionContext } from 'vscode';
import type { ILogger } from '@salesforce/metadata-preview-core';

type TelemetryProperties = Record<string, string>;
type TelemetryMeasurements = Record<string, number>;
export type ExtensionPackageJson = { name?: unknown };

/**
 * Minimal shape of the Salesforce Core extension's telemetry service that this
 * extension relies on. We never bundle a telemetry SDK; instead we broker the
 * `TelemetryService` that `salesforce.salesforcedx-vscode-core` exports at
 * runtime (keyed by our `aiKey`, scoped by `common.extname`).
 */
export type CoreTelemetryService = {
  initializeService: (context: ExtensionContext) => Promise<void>;
  sendCommandEvent: (
    commandName?: string,
    hrstart?: unknown,
    properties?: TelemetryProperties,
    measurements?: TelemetryMeasurements
  ) => void;
  sendException: (exceptionName: string, exceptionMessage: string) => void;
  isTelemetryExtensionConfigurationEnabled: () => boolean;
  sendExtensionActivationEvent: (hrstart: [number, number] | number) => void;
  sendExtensionDeactivationEvent: () => void;
};

type CoreExtensionApi = {
  services?: {
    TelemetryService?: {
      getInstance: (extensionName?: string) => CoreTelemetryService;
    };
  };
};

/**
 * Brokers the Salesforce Core extension (`salesforcedx-vscode-core`) so this
 * extension can reach shared services (today: `TelemetryService`) without a new
 * dependency. `loadDependencies` is idempotent and throws clear, actionable
 * errors when Core is missing or too old; every telemetry emit goes through the
 * never-throwing {@link VSCodeTelemetryProvider}, so a failure here degrades to
 * "no telemetry" rather than breaking preview.
 */
export class CoreExtensionService {
  private static readonly CORE_EXTENSION_ID = 'salesforce.salesforcedx-vscode-core';

  private static telemetryService: CoreTelemetryService | undefined;
  private static initialized = false;
  private static logger: ILogger | undefined;

  /** Set a diagnostic logger. Call before {@link loadDependencies}. */
  static setLogger(logger: ILogger): void {
    this.logger = logger;
  }

  /**
   * Find, activate (if needed), and initialize the Core extension's telemetry
   * service. Must run during activation before {@link getTelemetryService}.
   * Idempotent: a second call after success is a no-op.
   */
  static async loadDependencies(context: ExtensionContext): Promise<void> {
    if (this.initialized) {
      return;
    }

    const coreExtension = extensions.getExtension<CoreExtensionApi>(this.CORE_EXTENSION_ID);
    if (!coreExtension) {
      throw new Error(
        `Core Extension '${this.CORE_EXTENSION_ID}' not found. Make sure it's listed in extensionDependencies.`
      );
    }

    this.logger?.debug?.(`[CoreExtensionService] Core Extension found. isActive: ${coreExtension.isActive}`);

    if (!coreExtension.isActive) {
      this.logger?.debug?.('[CoreExtensionService] Activating Core Extension...');
      await coreExtension.activate();
      this.logger?.debug?.('[CoreExtensionService] Core Extension activated successfully.');
    }

    const coreApi = coreExtension.exports;
    const telemetryFactory = coreApi?.services?.TelemetryService;
    if (!telemetryFactory?.getInstance) {
      throw new Error(
        'Core Extension API is missing services.TelemetryService.getInstance(). Core Extension may be outdated or incompatible.'
      );
    }

    const packageJson = context.extension.packageJSON as ExtensionPackageJson;
    const extensionName = typeof packageJson.name === 'string' ? packageJson.name : undefined;
    this.logger?.debug?.('[CoreExtensionService] Initializing telemetry for extension:', extensionName);

    this.telemetryService = telemetryFactory.getInstance(extensionName);
    await this.telemetryService.initializeService(context);

    const isEnabled = this.telemetryService.isTelemetryExtensionConfigurationEnabled();
    this.logger?.debug?.('[CoreExtensionService] Telemetry initialized. Enabled:', isEnabled);

    this.initialized = true;
  }

  /** The brokered telemetry service. Throws if {@link loadDependencies} hasn't succeeded. */
  static getTelemetryService(): CoreTelemetryService {
    if (!this.initialized || !this.telemetryService) {
      throw new Error('CoreExtensionService not initialized. Call loadDependencies() during activation.');
    }
    return this.telemetryService;
  }

  static isInitialized(): boolean {
    return this.initialized;
  }

  /** Reset static state — used during deactivation and test isolation. */
  static reset(): void {
    CoreExtensionService.initialized = false;
    CoreExtensionService.telemetryService = undefined;
    CoreExtensionService.logger = undefined;
  }
}
