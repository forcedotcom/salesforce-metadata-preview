import { Org, SfdcUrl } from '@salesforce/core';
import { Record, OrgUtils } from '../../sdk';

/**
 * Implementation of OrgUtils for org-related operations.
 *
 * Built from an Org instance constructed from ICredentialStore-supplied credentials.
 */
export class OrgUtilsImpl implements OrgUtils {
  private readonly org: Org;

  constructor(org: Org) {
    this.org = org;
  }

  async querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> {
    const connection = this.org.getConnection();
    return await connection.singleRecordQuery<T>(query, { ...(options?.tooling ? { tooling: options.tooling } : {}) });
  }

  async getFrontdoorUrl(redirectUri?: string): Promise<string> {
    try {
      const frontDoorUrl = await this.org.getFrontDoorUrl(redirectUri);
      await new SfdcUrl(frontDoorUrl).checkLightningDomain();
      return frontDoorUrl;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to get frontdoor URL: ${message}`);
    }
  }
}
