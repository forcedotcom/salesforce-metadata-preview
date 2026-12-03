/**
 * Persistence record for a single preview org. Hosts decide where this lives
 * (disk via @salesforce/core config files for VS Code, in-memory or Redis-backed
 * for server hosts) but the engine only ever reads/writes through
 * {@link IPreviewStorage}.
 *
 * The record carries NO credentials. The live access token is never persisted;
 * it is re-minted in memory via `retrieve(recordId)` on each reuse. A host's
 * `IPreviewStorage` therefore holds zero sensitive token material.
 */
export type PreviewOrgRecord = {
  orgId: string;
  /**
   * The `PreviewOrgInfo` Tooling record id. The reuse path re-fetches a live JWT
   * via `retrieve(recordId)`. A record without it can't be reused, so
   * `VSCodePreviewStorage` skips such records and recreates the org.
   */
  recordId: string;
  username: string;
  instanceUrl: string;
  loginUrl?: string;
  userId?: string;
  sourceOrgId?: string;
  /** Opaque host-supplied grouping key; scopes reuse to (sourceOrgId, projectId). */
  projectId?: string;
  createdAt?: string;
  expiresAt?: string;
  isDeploymentDone?: boolean;
  isPermsetAssignmentDone?: boolean;
  /**
   * Set once sample data was written. Reset together with `isDeploymentDone` when the org is marked dirty,
   * so a redeploy re-seeds (until ID reuse lands, that adds another set of records on every redeploy).
   */
  isSeedDone?: boolean;
};

/**
 * Host-implemented persistence boundary for preview-org records (per-org
 * pipeline state; no credentials). The engine performs all reads and
 * writes through this interface — no host-specific persistence primitives
 * (e.g. AuthInfo, StateAggregator, ConfigFile) leak into the runtime.
 */
export interface IPreviewStorage {
  list(): Promise<PreviewOrgRecord[]>;
  get(orgId: string): Promise<PreviewOrgRecord | undefined>;
  save(record: PreviewOrgRecord): Promise<void>;
  delete(orgId: string): Promise<void>;
}
