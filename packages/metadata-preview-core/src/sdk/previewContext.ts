import type { Connection } from '@salesforce/core';
import type { IPreviewStorage } from './previewStorage';
import type { IProjectFiles } from './projectFiles';
import type { ILogger } from './logger';
import type { IUIService } from './uiService';
import type { PreviewHook } from './previewHook';

/**
 * Construction-time context the host wires once (or per-request, for stateless
 * hosts). The engine pulls every external dependency through this object —
 * persistence, project shape, source-org connection, optional logger / UI.
 */
export interface PreviewContext {
  /** Persistence for preview-org records (per-org pipeline state; no credentials). */
  storage: IPreviewStorage;
  /** Project-shape access (source paths to deploy, permission sets to assign). */
  projectFiles: IProjectFiles;
  /**
   * Returns a Connection to the user's current source org. The engine calls
   * this whenever it needs to talk to the source org (listing/identifying it,
   * reading frontdoor URL state, etc.). VS Code: `() => (await Org.create()).getConnection()`.
   * A web/server host: built per-request from the resolved alias/username via @salesforce/core.
   */
  getSourceConnection: () => Promise<Connection>;
  /**
   * Optional structured logger; defaults to a console-backed logger if omitted.
   *
   * Engine-scoped: the provided `ILogger` is held as instance state on the
   * `PreviewEngine` and threaded through the runtime and plugins (each plugin
   * receives a `child(plugin.metadata.id)`-tagged logger). There is no
   * process-global slot, so concurrent `PreviewEngine` instances in a
   * multi-tenant host (e.g. a Fastify server where each request builds its
   * own engine) log independently with no cross-tenant interleaving.
   */
  logger?: ILogger;
  /** Optional UI surface; defaults to a no-op implementation if omitted. */
  ui?: IUIService;
  /**
   * Opaque, stable, project-unique grouping key supplied by the host.
   * When provided, preview-org reuse is scoped to the (sourceOrgId, projectId)
   * pair — two projects sharing the same source org get independent preview orgs.
   * Omitting it preserves today's source-org-only behavior (additive, non-breaking).
   */
  projectId?: string;
  /**
   * Optional host-authored pipeline hooks that run in the same execution
   * machinery as built-in steps (retries, timeouts, `stopAfter`, error
   * propagation). Each hook attaches to a step by name + position — see
   * {@link PreviewHook} for the ordering contract.
   *
   * Use hooks to run metadata-type-specific publish work after
   * `deployMetadata` (e.g. AiAuthoringBundle publish, Flow activation) without
   * fork/patching the core lib. Omit for today's atomic pipeline behavior.
   */
  hooks?: PreviewHook[];
}
