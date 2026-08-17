import { Global, ConfigFile } from '@salesforce/core';
import { DeployedComponent } from '@salesforce/metadata-preview-core';

/**
 * Data structure for preview org metadata
 */
export type PreviewOrgFields = {
  orgId: string;
  username: string;
  recordId?: string;
  instanceUrl?: string;
  loginUrl?: string;
  userId?: string;

  // Your custom preview org fields
  expiresAt?: string;
  createdAt?: string;
  sourceOrgId?: string;
  projectId?: string;
  isDeploymentDone?: boolean;
  isPermsetAssignmentDone?: boolean;
  // Baseline of {fullName,type} deployed by the last successful deploy; the
  // destructive-diff feature reads it back to detect components removed from
  // local source. Persisted as a JSON array in the .preview.json file.
  deployedComponents?: DeployedComponent[];
};

/**
 * A config file that stores preview org metadata.
 *
 * Files are stored at: ~/.sfdx/<orgId>.preview.json
 *
 * @example
 * ```typescript
 * const config = await PreviewOrgConfig.create(
 *   PreviewOrgConfig.getOptions('00D5g000000abcEAQ')
 * );
 * config.set('previewType', 'scratch');
 * await config.write();
 * ```
 */
export class PreviewOrgConfig extends ConfigFile<ConfigFile.Options, PreviewOrgFields> {
  /**
   * Safety net: any field whose key matches these patterns is encrypted at rest
   * by ConfigFile. The current schema persists no such field (no token is
   * stored — it's re-minted via retrieve(recordId)); this guards against a
   * future sensitive-named field being added and silently written in plaintext.
   */
  protected static encryptedKeys = [/token/i, /password/i, /secret/i];

  /**
   * Get config options for a given org ID
   *
   * @param orgId The org ID (e.g., '00D5g000000abcEAQ')
   */
  public static getOptions(orgId: string): ConfigFile.Options {
    return {
      isGlobal: true, // Store in ~/.sfdx/. Making it global because we do not want the users to see / update the config
      isState: true, // Use state folder
      filename: `${orgId}.preview.json`,
      stateFolder: Global.SFDX_STATE_FOLDER // '.sfdx'
    };
  }
}
