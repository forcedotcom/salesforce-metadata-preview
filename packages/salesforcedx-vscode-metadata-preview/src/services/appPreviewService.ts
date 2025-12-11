import { CommandOutput, OrgDisplay, OrgInfo, SfCommandBuilder } from '@salesforce/salesforcedx-utils';
import { CliCommandExecutor, CliCommandExecution } from '@salesforce/salesforcedx-utils-vscode';
import * as vscode from 'vscode';
<<<<<<< Updated upstream:packages/salesforcedx-vscode-metadata-preview/src/services/appPreviewService.ts
import { ChannelService } from '@salesforce/salesforcedx-utils-vscode';

const channelService = ChannelService.getInstance('app-preview');

export class AppPreviewService {
  private constructor() {}

  static async previewAppMetadata(appName: string) {
    // Get the target org
    const org = await getTargetOrg();
    if (!org) {
      throw new Error('No org selected for preview');
=======
import { PluginMetadata } from '../sdk/pluginMetadata';
import { PreviewPlugin } from '../sdk/previewPlugin';
import { Logger } from '../logger/Logger';

const channelService = ChannelService.getInstance('app-preview');

export class CustomAppMetadata implements PreviewPlugin {
  private logger: Logger;

  constructor() {
    this.logger = new Logger('CustomAppMetadata');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.customApplication',
    name: 'Custom Application',
    version: '1.0.0',
    description: 'Preview and manage Salesforce Custom Applications',
    author: 'Salesforce',
    filePatterns: ['**/*.app-meta.xml'],
    supportsPreviewInIDE: false
  };

  async openPreview(org: OrgInfo, filePath: string): Promise<void> {
    this.logger.info('Opening custom app preview', { filePath });

    // Extract app name from filePath. app name ends with .app-meta.xml
    const appName = filePath?.split('/').pop()?.split('.')[0];
    if (!appName) {
      this.logger.error('No app name found in file path', { filePath });
      vscode.window.showErrorMessage('No app name found');
      return;
>>>>>>> Stashed changes:packages/salesforcedx-vscode-metadata-preview/src/metadata/customApp.ts
    }
    const selectedOrg = org;

    this.logger.debug('Extracted app name', { appName });

    const commandToExecute = new SfCommandBuilder()
      .withDescription('Lightning Application Local Preview')
      .withArg('lightning')
      .withArg('dev')
      .withArg('app')
      .withArg('-n')
      .withArg(appName)
      .withArg('-t')
      .withArg('desktop')
      .withFlag('--target-org', org.alias || org.username)
      .build();

    this.logger.info('Executing lightning dev app command', { appName, org: org.alias || org.username });

    const executor = new CliCommandExecutor(commandToExecute, {
      cwd: vscode.workspace.workspaceFolders?.[0].uri.fsPath,
      env: {
        OPEN_BROWSER: 'false',
        AUTO_ENABLE_LOCAL_DEV: 'true',
        AUTO_ENABLE_THIRD_PARTY_COOKIES: 'true',
        SKIP_API_VERSION_CHECK: 'true' // TODO: Temp fix
      }
    });
    const execution = executor.execute();

    // log the command output
    channelService.streamCommandOutput(execution);
    const cmdOutput = new CommandOutput();

    try {
      const output = await cmdOutput.getCmdResultLive(execution);
      const cliOutput = JSON.parse(output)?.result;

      this.logger.info('Lightning dev app command completed', { appName });
      console.log(cliOutput);

      // Subscribe to process exit for completion logging
      execution.processExitSubject.subscribe(exitCode => {
        this.logger.debug('Process exited', { exitCode });
      });

      // Subscribe to process errors
      execution.processErrorSubject.subscribe(error => {
        if (error) {
          this.logger.error('Process error occurred', error);
        }
      });
    } catch (error) {
      this.logger.error('Failed to execute lightning dev app command', error);
      throw error;
    }
  }
}

async function getTargetOrg(): Promise<OrgInfo | undefined> {
  try {
    console.log('[OrgSelector.getTargetOrg] Checking for default org');
    const orgDisplay = new OrgDisplay();
    const orgInfo = await orgDisplay.getOrgInfo();
    if (orgInfo) {
      console.log('[OrgSelector.getTargetOrg] Found default org:', {
        username: orgInfo.username,
        alias: orgInfo.alias,
        instanceUrl: orgInfo.instanceUrl
      });
      return orgInfo;
    }
    console.log('[OrgSelector.getTargetOrg] No default org found');
  } catch (error) {
    console.error('[OrgSelector.getTargetOrg] Error getting default org:', error);
  }
}
