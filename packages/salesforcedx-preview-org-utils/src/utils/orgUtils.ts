import { ChildProcess } from 'node:child_process';
import open, { Options } from 'open';
import { Org, SfdcUrl } from '@salesforce/core';
import { Record, UIService, OrgUtils, OrgInfo } from '@salesforce/salesforcedx-preview-core';

/**
 * Implementation of OrgUtils for org-related operations
 */
export class OrgUtilsImpl implements OrgUtils {
  readonly uiService: UIService;
  readonly orgInfo: OrgInfo;

  constructor(uiService: UIService, orgInfo: OrgInfo) {
    this.uiService = uiService;
    this.orgInfo = orgInfo;
  }

  async querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> {
    const org = await Org.create({ aliasOrUsername: this.orgInfo.username });
    const connection = org.getConnection();
    return await connection.singleRecordQuery<T>(query, { ...(options?.tooling ? { tooling: options.tooling } : {}) });
  }

  async openOrgUI(redirectUri?: string): Promise<void> {
    await this.uiService.withProgress('Opening org in browser...', async () => {
      const org = await Org.create({ aliasOrUsername: this.orgInfo.username });
      try {
        const frontDoorUrl = await org.getFrontDoorUrl(redirectUri);
        await new SfdcUrl(frontDoorUrl).checkLightningDomain();
        const childProcess = await openUrl(frontDoorUrl, {});
        childProcess.on('error', (error) => {
          const errorMsg = `Failed to launch browser: ${error.message}`;
          this.uiService.showError(errorMsg);
          throw new Error(errorMsg);
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        const errorMsg = `Failed to open org in browser: ${message}`;
        this.uiService.showError(errorMsg);
        throw new Error(errorMsg);
      }
    });
  }
}

const openUrl = async (url: string, options: Options): Promise<ChildProcess> => open(url, options);
