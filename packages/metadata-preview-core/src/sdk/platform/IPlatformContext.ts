import { IFileSystem } from './IFileSystem';
import { ILogger } from './ILogger';
import { ITelemetry } from './ITelemetry';
import { UIService } from '../ui/UIService';
import { IPreviewOrgStore } from './IPreviewOrgStore';
import { ISourceOrgResolver } from './ISourceOrgResolver';

/**
 * Platform context provided by the host environment.
 *
 * This is the single entry point for all host-specific services.
 * Each host (VS Code, App Studio, etc.) provides its own implementation
 * that satisfies these contracts.
 */
export interface IPlatformContext {
  /** File system access abstraction */
  readonly fileSystem: IFileSystem;

  /** Logging abstraction */
  readonly logger: ILogger;

  /** Telemetry/analytics abstraction */
  readonly telemetry: ITelemetry;

  /** UI notification and progress abstraction */
  readonly ui: UIService;

  /** Preview org metadata persistence */
  readonly previewOrgStore: IPreviewOrgStore;

  /** Source org resolution (for metadata retrieval) */
  readonly sourceOrgResolver: ISourceOrgResolver;

  /** Optional plugin-specific settings and feature flags */
  readonly pluginSettings?: Record<string, unknown>;
}
