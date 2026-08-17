/**
 * A metadata component identity: `{fullName, type}`, where `type` is the SDR
 * registry type NAME (e.g. `"ApexClass"`, `"CustomField"`). This matches SDR's
 * `MetadataMember` / `ComponentLike` shape, so a recorded component can be handed
 * straight to `ComponentSet.add(...)` to build a destructive-changes manifest.
 */
export type DeployedComponent = {
  fullName: string;
  type: string;
};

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
   * Baseline of the components deployed to this preview org by the LAST
   * successful deploy: the {@link DeployedComponent} identities SDR resolved from
   * source. Used to compute deletions on the next deploy: a component present in
   * this baseline but ABSENT from the current on-disk source was removed, so it is
   * marked for destructive delete (see the destructive-diff path in the deploy
   * step).
   */
  deployedComponents?: DeployedComponent[];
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
