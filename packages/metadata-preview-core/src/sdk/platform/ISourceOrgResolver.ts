/**
 * Identifies a source org without exposing CLI-core types to the SDK.
 *
 * Hosts return this from {@link ISourceOrgResolver}; the runtime hydrates
 * a live `Org` from `username` when it needs one.
 */
export interface SourceOrgInfo {
  /** Username of the authenticated user (NOT an alias). */
  username: string;
  /** Org ID (15- or 18-character) of the source org. */
  orgId: string;
}

/**
 * Source org resolver abstraction.
 *
 * Resolves the source org (the org from which metadata is retrieved)
 * for the current workspace/project.
 */
export interface ISourceOrgResolver {
  /**
   * Get the default source org for the current workspace.
   * @returns Source org identifier, or undefined if no default is set
   */
  getDefaultSourceOrg(): Promise<SourceOrgInfo | undefined>;
}
