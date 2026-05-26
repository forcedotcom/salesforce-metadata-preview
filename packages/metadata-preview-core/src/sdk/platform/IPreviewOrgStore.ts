/**
 * Preview org metadata (state).
 */
export interface PreviewOrgMetadata {
  /** Org ID */
  orgId: string;

  /** PreviewOrgInfo record ID (used for credential refresh) */
  recordId?: string;

  /** Preview org username */
  username?: string;

  /** Instance URL / Login URL */
  loginUrl?: string;

  /** User ID */
  userId?: string;

  /** Source org ID (the org from which this preview was created) */
  sourceOrgId?: string;

  /** Creation timestamp */
  createdAt?: string;

  /** Whether deployment has been completed */
  isDeploymentDone?: boolean;

  /** Whether permission set assignment has been completed */
  isPermsetAssignmentDone?: boolean;

  /** Whether the org is marked dirty (needs redeploy) */
  isDirty?: boolean;

  /** Workspace or project ID this org is associated with */
  workspaceId?: string;
}

/**
 * Preview org metadata storage abstraction.
 *
 * Tracks which preview orgs exist, their state, and when they were last used.
 * Separate from credentials (which live in ICredentialStore).
 */
export interface IPreviewOrgStore {
  /**
   * Retrieve preview org metadata.
   * @param orgId Org ID
   * @returns Metadata, or undefined if not found
   */
  get(orgId: string): Promise<PreviewOrgMetadata | undefined>;

  /**
   * Save preview org metadata (create or update).
   * @param orgId Org ID
   * @param metadata Partial metadata to save (will be merged with existing)
   */
  save(orgId: string, metadata: Partial<PreviewOrgMetadata>): Promise<void>;

  /**
   * List all preview orgs.
   * @returns Array of org metadata
   */
  list(): Promise<PreviewOrgMetadata[]>;

  /**
   * Remove preview org metadata.
   * @param orgId Org ID
   */
  delete(orgId: string): Promise<void>;

  /**
   * Check if metadata exists for an org.
   * @param orgId Org ID
   */
  exists(orgId: string): Promise<boolean>;
}
