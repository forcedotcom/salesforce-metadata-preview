import { Connection, Org, AuthInfo } from '@salesforce/core';
import { PreviewOrgExpiredError } from '../../sdk/platform/PreviewOrgExpiredError';

interface PreviewOrgInfoRecord {
  Id: string;
  AccessToken: string | null;
  LoginUrl: string | null;
  Username: string | null;
  Status: string;
}

/**
 * Loads a live Org object for a preview org by querying its PreviewOrgInfo
 * record from the source org via the Tooling API, then building the Org
 * from the returned access token entirely in memory.
 *
 * Raw access tokens are never surfaced to callers.
 */
export class PreviewOrgLoader {
  async load(recordId: string, sourceConnection: Connection): Promise<Org> {
    if (!this.isValidSalesforceId(recordId)) {
      throw new PreviewOrgExpiredError(`Invalid PreviewOrgInfo record ID format: ${recordId}`);
    }

    const query = `SELECT Id, AccessToken, LoginUrl, Username, Status FROM PreviewOrgInfo WHERE Id = '${recordId}' LIMIT 1`;
    const result = await sourceConnection.tooling.query<PreviewOrgInfoRecord>(query);

    if (!result.records || result.records.length === 0) {
      throw new PreviewOrgExpiredError(`PreviewOrgInfo record not found: ${recordId}`);
    }

    const record = result.records[0];

    if (record.Status === 'EXPIRED' || record.Status === 'FAILED') {
      throw new PreviewOrgExpiredError(`Preview org status is ${record.Status}`);
    }

    if (!record.AccessToken || !record.LoginUrl || !record.Username) {
      throw new PreviewOrgExpiredError('Preview org credentials not available');
    }

    const authInfo = await AuthInfo.create({
      accessTokenOptions: {
        accessToken: record.AccessToken,
        instanceUrl: record.LoginUrl
      }
    });
    const connection = await Connection.create({ authInfo });
    return Org.create({ connection });
  }

  private isValidSalesforceId(id: string): boolean {
    return /^[a-zA-Z0-9]{15}$|^[a-zA-Z0-9]{18}$/.test(id);
  }
}
