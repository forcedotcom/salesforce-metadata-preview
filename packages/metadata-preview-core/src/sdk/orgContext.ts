/**
 * Salesforce SObject record shape returned by SOQL. Plugin authors extend
 * this with the specific columns they SELECT (e.g.,
 * `interface AppDefinitionRecord extends SObjectRecord { DurableId: string }`).
 *
 * Renamed from `Record` to avoid shadowing TypeScript's global utility type
 * `Record<K, V>` in plugin authors' files.
 */
import { ILogger } from './logger';

export type SObjectRecord = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [field: string]: any;
  Id?: string;
  attributes?: {
    type: string;
    url: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [prop: string]: any;
  };
};

/**
 * Restricted interface for plugin operations - only allows querying.
 *
 * This is the public surface plugin authors implement against; it's
 * deliberately narrow (a single `querySingleRecord`) so plugins remain
 * decoupled from `Org`/`Connection` and runtime-internal concerns.
 */
export interface PluginOrgContext {
  /**
   * Execute a SOQL query expected to match a single record.
   *
   * Resolves to the record, or `undefined` when the query matches NO rows (the
   * "metadata not in the org" case — callers render a clean "not found"). Any
   * real failure — an ambiguous multi-row match, an auth/permission error, a
   * network error — REJECTS so callers don't misreport it as "not found".
   *
   * @param query - SOQL query string
   * @param options - Query options (e.g., tooling API)
   */
  querySingleRecord<T extends SObjectRecord>(query: string, options: { tooling?: boolean }): Promise<T | undefined>;

  /**
   * Structured logger for this plugin invocation. Engine-scoped: the engine
   * supplies a `child(plugin.metadata.id)`-tagged logger per preview, so it is
   * safe to use in multi-tenant hosts (concurrent `PreviewEngine` instances do
   * not share or scramble log routing).
   */
  readonly logger: ILogger;
}
