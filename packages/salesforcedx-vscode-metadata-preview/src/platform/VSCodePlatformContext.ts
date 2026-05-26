import { IPlatformContext, IFileSystem, ILogger, ITelemetry, UIService } from '@salesforce/metadata-preview-core';
import { IPreviewOrgStore, ISourceOrgResolver } from '@salesforce/metadata-preview-core';
import * as vscode from 'vscode';
import { VSCodeFileSystem } from './VSCodeFileSystem';
import { VSCodeLogger } from './VSCodeLogger';
import { VSCodeTelemetry } from './VSCodeTelemetry';
import { VSCodeUIService } from '../ui/VSCodeUIService';
import { VSCodePreviewOrgStore } from './VSCodePreviewOrgStore';
import { VSCodeSourceOrgResolver } from './VSCodeSourceOrgResolver';

/**
 * VS Code implementation of IPlatformContext.
 */
export class VSCodePlatformContext implements IPlatformContext {
  readonly fileSystem: IFileSystem;
  readonly logger: ILogger;
  readonly telemetry: ITelemetry;
  readonly ui: UIService;
  readonly previewOrgStore: IPreviewOrgStore;
  readonly sourceOrgResolver: ISourceOrgResolver;
  readonly pluginSettings?: Record<string, unknown>;

  constructor(_context: vscode.ExtensionContext) {
    this.fileSystem = new VSCodeFileSystem();
    this.logger = new VSCodeLogger('Salesforce Metadata Preview');
    this.telemetry = new VSCodeTelemetry();
    this.ui = new VSCodeUIService();
    this.previewOrgStore = new VSCodePreviewOrgStore();
    this.sourceOrgResolver = new VSCodeSourceOrgResolver();
    this.pluginSettings = this.loadPluginSettings();
  }

  private loadPluginSettings(): Record<string, unknown> {
    const config = vscode.workspace.getConfiguration('salesforce.metadataPreview');
    const settings: Record<string, unknown> = {};

    settings.enableTelemetry = config.get<boolean>('enableTelemetry', true);
    settings.defaultPreviewBrowser = config.get<string>('defaultBrowser', 'simple');
    settings.autoDeployOnSave = config.get<boolean>('autoDeployOnSave', false);

    return settings;
  }

  dispose(): void {
    if (this.logger instanceof VSCodeLogger) {
      this.logger.dispose();
    }
  }
}
