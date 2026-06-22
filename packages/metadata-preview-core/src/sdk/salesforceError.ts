/**
 * Salesforce API error structure
 */
export interface SalesforceError extends Error {
  errorCode?: string;
  name: string;
}

/**
 * Type guard to check if error is a Salesforce error
 */
export function isSalesforceError(error: unknown): error is SalesforceError {
  return error instanceof Error && 'errorCode' in error;
}
