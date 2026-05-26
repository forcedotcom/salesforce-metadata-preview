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
 * Narrow contract handed to plugins. Plugins read from the preview org via SOQL only.
 */
export interface PluginOrgContext {
  /**
   * Executes a SOQL query and returns a single record.
   * @param query SOQL query string
   * @param options Query options (e.g., tooling API)
   * @returns Single record result
   */
  querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T>;
}

/**
 * Runtime-only extension of {@link PluginOrgContext}. Adds frontdoor URL composition
 * for use inside the orchestrator; not exposed to plugins.
 */
export interface OrgUtils extends PluginOrgContext {
  /**
   * Gets the frontdoor URL for the org with optional redirect URI.
   * @param redirectUri Optional relative URI to redirect to after authentication
   * @returns The frontdoor URL
   */
  getFrontdoorUrl(redirectUri?: string): Promise<string>;
}
