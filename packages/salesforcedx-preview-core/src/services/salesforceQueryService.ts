import { Logger } from '../logger/Logger';

export interface QueryResult<T = any> {
  done: boolean;
  totalSize: number;
  records: T[];
}

/**
 * Service for executing SOQL queries against Salesforce REST API
 */
export class SalesforceQueryService {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('SalesforceQueryService');
  }

  /**
   * Executes a SOQL query against Salesforce
   * @param instanceUrl - Salesforce instance URL
   * @param accessToken - OAuth access token
   * @param apiVersion - Salesforce API version
   * @param query - SOQL query string
   * @returns Query result or null if no records found
   */
  async executeQuery<T = any>(
    instanceUrl: string,
    accessToken: string,
    apiVersion: string,
    query: string
  ): Promise<QueryResult<T> | null> {
    const encodedQuery = encodeURIComponent(query);
    const apiUrl = `${instanceUrl}/services/data/v${apiVersion}/query?q=${encodedQuery}`;

    this.logger.debug('Executing SOQL query', { query });

    try {
      const response = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        this.logger.error('Query request failed', { status: response.status, statusText: response.statusText });
        return null;
      }

      const data = (await response.json()) as QueryResult<T>;

      if (data?.done && data.records?.length > 0) {
        this.logger.debug('Query returned results', { totalSize: data.totalSize });
        return data;
      }

      this.logger.debug('Query returned no results');
      return null;
    } catch (error) {
      this.logger.error('Query execution failed', error);
      throw error;
    }
  }
}
