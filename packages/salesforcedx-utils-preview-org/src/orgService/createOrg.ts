import { CommandOutput, OrgDisplay, OrgInfo, SfCommandBuilder } from '@salesforce/salesforcedx-utils';
import { CliCommandExecutor, CliCommandExecution } from '@salesforce/salesforcedx-utils-vscode';
import * as vscode from 'vscode';
import { ChannelService } from '@salesforce/salesforcedx-utils-vscode';

const channelService = ChannelService.getInstance('preview-org-creation');

/**
 * Create a preview org from a snapshot of the current default org.
 * Returns the CLI result payload.
 */
export const createOrg = async (): Promise<unknown> => {
  const orgDisplay = new OrgDisplay();
  const orgInfo = await orgDisplay.getOrgInfo();
  const username = orgInfo.username;

  const commandToExecute = new SfCommandBuilder()
    .withDescription('Lightning Application Local Preview')
    .withArg('org')
    .withArg('create')
    .withArg('snapshot')
    .withArg('-v')
    .withArg(username)
    .withArg('-o')
    .withArg(orgInfo.alias || username)
    .withArg('-n')
    .withArg('scratch-org')
    .withJson()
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
  return cliOutput;
};