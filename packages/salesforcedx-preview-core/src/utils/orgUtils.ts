import { OrgInfo } from '../types/orgInfo';
import { UIService } from '../ui/UIService';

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
 * Utility interface for org-related operations
 */
export interface OrgUtils {
  readonly uiService: UIService;
  readonly orgInfo: OrgInfo;

  /**
   * Executes a SOQL query and returns a single record
   * @param query - SOQL query string
   * @param options - Query options (e.g., tooling API)
   */
  querySingleRecord<T extends Record>(query: string, options: { tooling?: boolean }): Promise<T>;

  /**
   * Opens the org in a browser with optional redirect URI
   * @param redirectUri - Optional relative URI to redirect to after authentication
   */
  openOrgUI(redirectUri?: string): Promise<void>;
}
