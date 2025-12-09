import { CommandOutput, OrgDisplay, OrgInfo, SfCommandBuilder } from '@salesforce/salesforcedx-utils';
import { CliCommandExecutor, CliCommandExecution } from '@salesforce/salesforcedx-utils-vscode';
import * as vscode from 'vscode';
import { ChannelService } from '@salesforce/salesforcedx-utils-vscode';

const channelService = ChannelService.getInstance('app-preview');

export class AppPreviewService {
  private constructor() {}

  static async previewAppMetadata(appName: string) {
    // Get the target org
    const org = await getTargetOrg();
    if (!org) {
      throw new Error('No org selected for preview');
    }
    const selectedOrg = org;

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
