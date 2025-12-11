// Implement PluginMetadata for Custom App
import { CommandOutput, OrgInfo, SfCommandBuilder } from '@salesforce/salesforcedx-utils';
import { ChannelService, CliCommandExecutor } from '@salesforce/salesforcedx-utils-vscode';
import * as vscode from 'vscode';
import { PluginMetadata } from '../sdk/pluginMetadata';
import { PreviewPlugin } from '../sdk/previewPlugin';

const channelService = ChannelService.getInstance('app-preview');

export class CustomAppMetadata implements PreviewPlugin {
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
    // Extract app name from filePath. app name ends with .app-meta.xml
    const appName = filePath?.split('/').pop()?.split('.')[0];
    if (!appName) {
      vscode.window.showErrorMessage('No app name found');
      return;
    }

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
    const output = await cmdOutput.getCmdResultLive(execution);
    const cliOutput = JSON.parse(output)?.result;
    console.log(cliOutput);

    // Subscribe to process exit for completion logging
    execution.processExitSubject.subscribe(exitCode => {
      // todo: implement
    });

    // Subscribe to process errors
    execution.processErrorSubject.subscribe(error => {
      if (error) {
        // todo: implement
      }
    });
  }
}
