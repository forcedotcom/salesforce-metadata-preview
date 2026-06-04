/**
 * Persistence record for a single preview org. Hosts decide where this lives
 * (disk via @salesforce/core auth files for VS Code, in-memory or Redis-backed
 * for server hosts) but the engine only ever reads/writes through
 * {@link IPreviewStorage}.
 *
 * SECURITY: `accessToken` is sensitive credential material. Implementations
 * MUST encrypt at rest and avoid logging the value. The VS Code adapter
 * delegates to `@salesforce/core`'s AuthInfo (which encrypts on disk via
 * keychain/keytar). Server-side hosts that swap in a Redis or DB store are
 * responsible for at-rest encryption.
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
  /**
   * Sensitive — must be encrypted at rest. Only a fallback: the authoritative
   * token comes from `retrieve(recordId)`; this cached value is used when the
   * API doesn't return a fresh token.
   */
  accessToken: string;
  instanceUrl: string;
  loginUrl?: string;
  userId?: string;
  sourceOrgId?: string;
  createdAt?: string;
  expiresAt?: string;
  isDeploymentDone?: boolean;
  isPermsetAssignmentDone?: boolean;
};

/**
 * Host-implemented persistence boundary for preview-org records (credentials
 * plus per-org pipeline state combined). The engine performs all reads and
 * writes through this interface — no host-specific persistence primitives
 * (e.g. AuthInfo, StateAggregator, ConfigFile) leak into the runtime.
 */
export interface IPreviewStorage {
  list(): Promise<PreviewOrgRecord[]>;
  get(orgId: string): Promise<PreviewOrgRecord | undefined>;
  save(record: PreviewOrgRecord): Promise<void>;
  delete(orgId: string): Promise<void>;
}
