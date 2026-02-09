import { Logger } from '../logger/Logger';
import { OrgInfo } from '../types/orgInfo';
import { Org } from '@salesforce/core';

/**
 * Service for executing SOQL queries against Salesforce
 */
export class SalesforceQueryService {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('SalesforceQueryService');
  }

  /**
   * Executes a SOQL query and returns a single record
   * @param orgInfo - Org information containing username
   * @param query - SOQL query string
   * @returns Query result or null if no records found
   */
  async executeQuery<T = any>(orgInfo: OrgInfo, query: string): Promise<T | null> {
    try {
      const org = await Org.create({ aliasOrUsername: orgInfo.username });
      const connection = org.getConnection();
      return (await connection.singleRecordQuery(query)) as T;
    } catch (error) {
      this.logger.error('SOQL query failed', { query, error });
      throw error;
    }
  }
}
