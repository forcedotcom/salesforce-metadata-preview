import * as vscode from 'vscode';
import { Org, SfdcUrl } from '@salesforce/core';
import { Record, UIService, OrgUtils } from '@salesforce/salesforcedx-preview-core';

/**
 * Implementation of OrgUtils for org-related operations
 */
export class OrgUtilsImpl implements OrgUtils {
  readonly uiService: UIService;
  readonly org: Org;

  constructor(uiService: UIService, org: Org) {
    this.uiService = uiService;
    this.org = org;
  }

  async querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> {
    const connection = this.org.getConnection();
    return await connection.singleRecordQuery<T>(query, { ...(options?.tooling ? { tooling: options.tooling } : {}) });
  }

  async openOrgUI(redirectUri?: string): Promise<void> {
    await this.uiService.withProgress('Opening org in browser...', async () => {
      try {
        const frontDoorUrl = await this.org.getFrontDoorUrl(redirectUri);
        await new SfdcUrl(frontDoorUrl).checkLightningDomain();
        await vscode.commands.executeCommand('simpleBrowser.show', frontDoorUrl);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        throw new Error(`Failed to open org in browser: ${message}`);
      }
    });
  }
}
