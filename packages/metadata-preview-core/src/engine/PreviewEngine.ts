import { ILogger } from '../sdk/logger';
import { IUIService } from '../sdk/uiService';
import { PreviewContext } from '../sdk/previewContext';
import { PreviewPlugin } from '../sdk/previewPlugin';
import { PreviewResult } from '../sdk/previewResult';
import { isPreviewOrgError } from '../sdk/previewOrgErrors';
import { OrgManager } from '../runtime/orgManager/orgManager';
import { PreviewOrchestrator } from '../runtime/orchestrator/previewOrchestrator';
import { PluginManager } from '../runtime/pluginManager';
import { OrgUtilsImpl } from '../runtime/utils/orgUtilsImpl';

/**
 * Map a pipeline error into a `failed` {@link PreviewResult}. When the error is
 * a typed {@link PreviewOrgError}, its machine-readable `code` / `retryable` /
 * server `errorCode` are carried through so the host can route (HTTP status,
 * retry) without parsing `reason`. For a generic error, only `reason` is set
 * (treat as a generic failure). `fallbackReason` is used when no error object
 * is available (e.g. a step failed without capturing a throwable).
 */
const toFailedResult = (
  error: unknown,
  fallbackReason = 'Preview failed'
): Extract<PreviewResult, { status: 'failed' }> => {
  if (isPreviewOrgError(error)) {
    return {
      status: 'failed',
      reason: error.message,
      code: error.code,
      retryable: error.retryable,
      errorCode: error.errorCode
    };
  }
  const reason = error instanceof Error ? error.message : error !== undefined ? String(error) : fallbackReason;
  return { status: 'failed', reason };
};

/**
 * Default ILogger that forwards to `console.*`. Used when the host doesn't
 * supply one. Kept package-private; not part of the public API.
 *
 * `child(name)` accumulates component tags and prepends them (`[a] [b] msg`)
 * so the console fallback preserves the same per-component / per-plugin
 * attribution a host logger would — the engine calls `child(...)` for every
 * runtime component and per plugin id.
 */
const createConsoleLogger = (tags: readonly string[] = []): ILogger => {
  const prefix = tags.length ? tags.map(t => `[${t}]`).join(' ') + ' ' : '';
  return {
    // eslint-disable-next-line no-console
    debug: (message, ...args) => console.debug(`${prefix}${message}`, ...args),
    // eslint-disable-next-line no-console
    info: (message, ...args) => console.info(`${prefix}${message}`, ...args),
    // eslint-disable-next-line no-console
    warn: (message, ...args) => console.warn(`${prefix}${message}`, ...args),
    error: (message, error, ...args) =>
      // Only forward `error` when present, so the fallback doesn't print a
      // trailing `undefined`.
      // eslint-disable-next-line no-console
      error !== undefined
        ? console.error(`${prefix}${message}`, error, ...args)
        : console.error(`${prefix}${message}`, ...args),
    child: (name: string) => createConsoleLogger([...tags, name])
  };
};

const consoleLogger: ILogger = createConsoleLogger();

/**
 * Default IUIService that drops messages on the floor and just runs the task.
 * Used when the host doesn't supply one (e.g. server-side hosts).
 */
const noopUIService: IUIService = {
  showError: () => {},
  showWarning: () => {},
  showInfo: () => {},
  withProgress: (_title, task) => task()
};

/**
 * High-level facade that hosts construct once at startup. Composes the runtime
 * (PluginManager + OrgManager + PreviewOrchestrator + OrgUtilsImpl) into the
 * three entrypoints hosts actually need: `preview()`, `markDirty()`,
 * `deleteAll()`, plus plugin lookup helpers for editor-button context keys.
 */
export class PreviewEngine {
  private readonly ui: IUIService;
  private readonly logger: ILogger;
  private readonly pluginManager: PluginManager;
  private readonly orgManager: OrgManager;
  private readonly orchestrator: PreviewOrchestrator;

  /**
   * @param ctx - Construction-time context (storage, project files, source
   * connection callback, optional logger / UI).
   *
   * The supplied `ILogger` (or the console fallback) is held as engine-scoped
   * instance state and threaded into the runtime — no process-global slot — so
   * concurrent `PreviewEngine` instances in a multi-tenant host log
   * independently.
   */
  constructor(ctx: PreviewContext) {
    this.logger = ctx.logger ?? consoleLogger;
    this.ui = ctx.ui ?? noopUIService;
    this.pluginManager = new PluginManager(this.ui, this.logger);
    this.orgManager = new OrgManager(ctx.storage, ctx.getSourceConnection, this.ui, this.logger);
    this.orchestrator = new PreviewOrchestrator(this.orgManager, ctx.projectFiles, this.ui, this.logger);
  }

  /** Find the plugin that handles a given file path, if any. */
  findPlugin(filePath: string): PreviewPlugin | undefined {
    return this.pluginManager.findPluginForFile(filePath);
  }

  /**
   * Run the preview pipeline for a single file.
   *
   * Returns a {@link PreviewResult} discriminated union the host can map to
   * its surface (HTTP status for App Studio, `simpleBrowser.show` for VS
   * Code). User-facing error messages are still surfaced via
   * {@link IUIService}; the discriminator is purely for programmatic routing.
   *
   *  - `{ status: 'ok', frontdoorUrl }` — pipeline succeeded; open the URL.
   *  - `{ status: 'no-plugin' }` — no plugin handles the file (404 / 422).
   *  - `{ status: 'failed', reason }` — pipeline threw or a step failed (5xx).
   */
  async preview({ filePath }: { filePath: string }): Promise<PreviewResult> {
    const plugin = this.findPlugin(filePath);
    if (!plugin) {
      this.ui.showError('No preview plugin handles this file');
      return { status: 'no-plugin' };
    }

    try {
      const outcome = await this.orchestrator.setupPreviewOrg(plugin.metadata.assignPermsets ?? false);
      if (!outcome.ok) {
        // The orchestrator already surfaced the failure via IUIService. Carry
        // the typed classification (if the failing step threw a PreviewOrgError)
        // out to the host so it can route on code/retryable instead of parsing
        // text; falls back to a generic sentinel when no error was captured.
        return toFailedResult(outcome.error, 'org-setup-failed');
      }

      const orgUtils = new OrgUtilsImpl(outcome.handle.connection, this.logger.child(plugin.metadata.id));
      const relativeUrl = await this.ui.withProgress('Grabbing the metadata URL...', () =>
        plugin.getMetadataUIURL(orgUtils, filePath)
      );
      const frontdoorUrl = await this.ui.withProgress('Opening org in browser...', () =>
        orgUtils.getFrontdoorUrl(relativeUrl)
      );
      return { status: 'ok', frontdoorUrl };
    } catch (error) {
      const result = toFailedResult(error);
      this.ui.showError(`Preview failed: ${result.reason}`);
      return result;
    }
  }

  /** Mark every preview org for the current source org as needing redeploy. */
  async markDirty(): Promise<void> {
    await this.orgManager.markPreviewOrgDirty();
  }

  /** Delete every preview org for the current source org. */
  async deleteAll(): Promise<void> {
    await this.orgManager.deleteAllPreviewOrgs();
  }
}
