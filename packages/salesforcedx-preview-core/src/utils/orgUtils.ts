import { Org } from '@salesforce/core';

/**
 * Salesforce record type with standard fields
 */
export type Record = {
  [field: string]: any;
  Id?: string;
  attributes?: {
    type: string;
    url: string;
    [prop: string]: any;
  };
};

/**
 * Restricted interface for plugin operations - only allows querying
 */
export interface PluginOrgContext {
  /**
   * Executes a SOQL query and returns a single record
   * @param query - SOQL query string
   * @param options - Query options (e.g., tooling API)
   */
  querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T>;
}

/**
 * Full utility interface for org-related operations (internal use only)
 */
export interface OrgUtils extends PluginOrgContext {
  readonly org: Org;

  /**
   * Gets the frontdoor URL for the org with optional redirect URI
   * @param redirectUri - Optional relative URI to redirect to after authentication
   * @returns The frontdoor URL
   */
  getFrontdoorUrl(redirectUri?: string): Promise<string>;
}
