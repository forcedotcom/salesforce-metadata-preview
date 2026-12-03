import { ILogger } from '../sdk/logger';
import { IUIService } from '../sdk/uiService';
import { ITelemetry, NoOpTelemetry } from '../sdk/telemetry';
import { PreviewContext } from '../sdk/previewContext';
import { PreviewPlugin, PluginProjectFiles } from '../sdk/previewPlugin';
import { PreviewResult, PreviewProvisionResult, PreviewDeployResult, PreviewAppUrlResult } from '../sdk/previewResult';
import { isPreviewOrgError } from '../sdk/previewOrgErrors';
import { OrgManager } from '../runtime/orgManager/orgManager';
import { PreviewOrchestrator } from '../runtime/orchestrator/previewOrchestrator';
import { SeedDataOptions } from '../sdk/seedDataOptions';
import { SeedDataConfig, StepConfigMap } from '../runtime/orchestrator/contracts/setupStepConfig';
import { StepName } from '../runtime/orchestrator/steps/stepNameEnum';
import { PluginManager } from '../runtime/pluginManager';
import { OrgUtilsImpl } from '../runtime/utils/orgUtilsImpl';
import { messageOf } from '../runtime/utils/utils';

/** Map only the host-settable fields onto the seed step's config, under the step's name. */
function toSeedStepConfigs(seedData?: SeedDataOptions): StepConfigMap | undefined {
  const seedConfig: SeedDataConfig | undefined = seedData && {
    enabled: seedData.enabled,
    maxObjects: seedData.maxObjects
  };
  return seedConfig && { [StepName.SeedData]: seedConfig };
}

/**
 * Map a pipeline error into a `failed` {@link PreviewResult}. When the error is
 * a typed {@link PreviewOrgError}, its machine-readable `code` / `retryable` /
 * server `errorCode` are carried through so the host can route (HTTP status,
 * retry) without parsing `reason`. For a generic error, only `reason` is set
 * (treat as a generic failure). `fallbackReason` is used when no error object
 * is available (e.g. a step failed without capturing a throwable).
 *
 * `detail` (a diagnostic chain a host can show in a collapsible box, ONE entry
 * per line) reaches the result two ways, and BOTH branches can set it:
 *  - the caller-supplied `detail` argument (the orchestrator outcome — e.g. the
 *    deploy step's formatted component-failure summary, one entry per failing
 *    component) is threaded through in EVERY branch, typed or generic; and
 *  - in the typed-error branch ONLY, if that typed error carried an `Error`
 *    `cause`, the cause's `stack` (falling back to its `message`) is lifted as a
 *    single-entry chain and takes precedence over the argument (`errorDetail ?? detail`).
 * We deliberately do NOT synthesize `detail` from a top-level error's own JS
 * stack (a construction-site stack is developer noise and needlessly widens the
 * surface a hostile server string could ride in on) — so a typed error with no
 * cause and no orchestrator detail, and a generic error with no orchestrator
 * detail, both leave `detail` undefined. A deploy failure is exactly the generic
 * case that DOES carry `detail`: the failing step captures the raw deploy
 * response (neither typed nor an `Error`), and passes its component-failure
 * summary as the `detail` argument.
 *
 * For an error that is neither a typed nor an `Error` instance (e.g. that raw
 * deploy-response object), we prefer `fallbackReason` over `String(error)` so the
 * surfaced `reason` never degrades to `"[object Object]"`. Callers pass a
 * human-usable fallback (the failing step's message via `outcome.reason`);
 * `reason` is thus always human-usable.
 *
 * `fixable` comes from the orchestrator outcome (a step's agent-repairable flag)
 * and is threaded straight through in every branch — but it's set only by the
 * deploy step, so typed preview-org lifecycle errors leave it undefined (correct:
 * those are not user-code errors an agent can repair).
 */
const toFailedResult = (
  error: unknown,
  fallbackReason = 'Preview failed',
  detail?: string[],
  fixable?: boolean
): Extract<PreviewResult, { status: 'failed' }> => {
  if (isPreviewOrgError(error)) {
    // `cause` is stored as a property on the base class (the ES2022 `Error`
    // `cause` option is unavailable under the es2020 lib target), so it isn't on
    // the `Error` type here — read it through a cast. Only lift a diagnostic
    // chain when the cause is a real `Error` (its stack, else its message),
    // wrapped as a single-entry chain to match `detail`'s per-line shape.
    const cause = (error as Error & { cause?: unknown }).cause;
    const errorDetail = cause instanceof Error ? [cause.stack ?? cause.message] : undefined;
    return {
      status: 'failed',
      reason: error.message,
      code: error.code,
      retryable: error.retryable,
      errorCode: error.errorCode,
      detail: errorDetail ?? detail,
      fixable
    };
  }
  const reason = error instanceof Error ? error.message : fallbackReason;
  return { status: 'failed', reason, detail, fixable };
};

/**
 * Default console-backed `ILogger` for when the host supplies none. `child(name)`
 * accumulates tags and prepends them (`[a] [b] msg`) to preserve per-component /
 * per-plugin attribution.
 */
const createConsoleLogger = (tags: readonly string[] = []): ILogger => {
  const prefix = tags.length ? tags.map(t => `[${t}]`).join(' ') + ' ' : '';
  return {
    debug: (message, ...args) => console.debug(`${prefix}${message}`, ...args),
    info: (message, ...args) => console.info(`${prefix}${message}`, ...args),
    warn: (message, ...args) => console.warn(`${prefix}${message}`, ...args),
    // Only forward `error` when present, so the fallback doesn't print a trailing `undefined`.
    error: (message, error, ...args) =>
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
   * Host file-read capability, narrowed to `readFile` and handed to plugins that
   * inspect deployed source (e.g. customApp's UIBundle detection). Undefined-safe:
   * `Pick<IProjectFiles,'readFile'>` where `readFile` itself is optional, so a
   * host that omits it just makes those plugins degrade.
   */
  private readonly projectFiles: PluginProjectFiles;
  /**
   * Host telemetry sink (or {@link NoOpTelemetry} when the host provides none /
   * disables it). Threaded into the orchestrator so the pipeline can emit
   * low-cardinality per-step timing and deploy-scale events. Best-effort by
   * contract: implementations never throw, so emitting can't break a preview.
   */
  private readonly telemetry: ITelemetry;

  /**
   * @param ctx - Construction-time context (storage, project files, source
   * connection callback, optional logger / UI / telemetry).
   *
   * The supplied `ILogger` (or the console fallback) is held as engine-scoped
   * instance state and threaded into the runtime — no process-global slot — so
   * concurrent `PreviewEngine` instances in a multi-tenant host log
   * independently.
   */
  constructor(ctx: PreviewContext) {
    this.logger = ctx.logger ?? consoleLogger;
    this.ui = ctx.ui ?? noopUIService;
    this.telemetry = ctx.telemetry ?? new NoOpTelemetry();
    this.pluginManager = new PluginManager(this.ui, this.logger);
    this.orgManager = new OrgManager(ctx.storage, ctx.getSourceConnection, this.ui, this.logger, ctx.projectId);
    this.orchestrator = new PreviewOrchestrator(
      this.orgManager,
      ctx.projectFiles,
      this.ui,
      this.logger,
      this.telemetry
    );
    // Narrow to just `readFile` for plugins — they can't reach getSourcePaths /
    // listPermissionSets. `readFile` stays optional, so a host that omits it
    // makes source-inspecting plugins (customApp UIBundle detection) degrade.
    this.projectFiles = { readFile: ctx.projectFiles.readFile?.bind(ctx.projectFiles) };
  }

  /** Find the plugin that handles a given file path, if any. */
  findPlugin(filePath: string): PreviewPlugin | undefined {
    return this.pluginManager.findPluginForFile(filePath);
  }

  /**
   * Run the preview pipeline.
   *
   * Returns a {@link PreviewResult} discriminated union the host can map to
   * its surface (an HTTP status for a web/server host, `simpleBrowser.show`
   * for VS Code). User-facing error messages are still surfaced via
   * {@link IUIService}; the discriminator is purely for programmatic routing.
   *
   *  - `{ status: 'ok', frontdoorUrl }` — pipeline succeeded; open the URL.
   *  - `{ status: 'no-plugin' }` — no plugin handles the file (404 / 422).
   *  - `{ status: 'failed', reason }` — pipeline threw or a step failed (5xx).
   *
   * `filePath` is optional: when omitted (a no-file invocation, e.g. the
   * Agentforce Vibes "Create preview org" home-page entry point), the engine
   * selects the home plugin EXPLICITLY by id — NOT via `findPlugin`'s glob
   * matching, since the home plugin's `filePatterns` is empty and never matches
   * a file — and runs the same provision→frontdoor path, opening the org's
   * home page. When `filePath` is present, behavior is unchanged: `findPlugin`
   * resolves the file-backed plugin, guarding `no-plugin` when none matches.
   */
  async preview({ filePath, seedData }: { filePath?: string; seedData?: SeedDataOptions }): Promise<PreviewResult> {
    if (filePath === undefined) {
      // No-file invocation → home-page preview. The home plugin ignores the
      // file argument, so pass an empty string; the shared runner provisions
      // the org and frontdoors '/lightning/page/home'.
      const homePlugin = this.pluginManager.getPluginById('salesforce.home');
      if (!homePlugin) {
        // Defensive: the home plugin is registered in getAllPlugins(); reaching
        // here means a misconfigured registry, not a user action. Log it so the
        // misconfiguration is diagnosable rather than silently surfacing a
        // file-oriented error for a no-file request.
        this.logger.error('Home preview plugin (salesforce.home) is not registered');
        this.ui.showError('Preview is unavailable: the home-page plugin is not registered');
        return { status: 'no-plugin' };
      }
      return this.runPreview(homePlugin, '', seedData);
    }

    const plugin = this.findPlugin(filePath);
    if (!plugin) {
      this.ui.showError('No preview plugin handles this file');
      return { status: 'no-plugin' };
    }

    return this.runPreview(plugin, filePath, seedData);
  }

  /**
   * Shared provision→frontdoor pipeline for an already-selected plugin. Both
   * the file-backed path and the no-file home path route here so the org
   * setup, stage reporting, URL resolution, and failure mapping stay identical.
   */
  private async runPreview(
    plugin: PreviewPlugin,
    filePath: string,
    seedData?: SeedDataOptions
  ): Promise<PreviewResult> {
    // Hold the run's org IDs at function scope so a throw AFTER a successful
    // provision (the URL/frontdoor resolution below lands in the catch, past the
    // point `outcome` is in scope) still carries them onto the failed result,
    // matching the !ok branch. Without this, a post-provision failure would emit
    // an outcome event with neither ID even though the org exists.
    let sourceOrgId: string | undefined;
    let orgId: string | undefined;
    try {
      const assignPermsets = plugin.metadata.assignPermsets ?? false;
      const stepConfigs = toSeedStepConfigs(seedData);
      const outcome = stepConfigs
        ? await this.orchestrator.setupPreviewOrg(assignPermsets, stepConfigs)
        : await this.orchestrator.setupPreviewOrg(assignPermsets);
      if (!outcome.ok) {
        // Carry the typed classification out so the host can route on
        // code/retryable; falls back to the failing step's message (`reason`) so
        // the surfaced reason is human-usable even for a non-Error capture.
        const result = toFailedResult(
          outcome.error,
          outcome.reason ?? 'org-setup-failed',
          outcome.detail,
          outcome.fixable
        );
        // Lift the org IDs the orchestrator captured so a host can stamp them on
        // outcome telemetry for support triage. sourceOrgId is present once the
        // source org resolved, so it survives a pre-org failure; orgId only once
        // a preview org was provisioned (e.g. a later deploy/assign failure).
        if (outcome.sourceOrgId) {
          result.sourceOrgId = outcome.sourceOrgId;
        }
        if (outcome.orgId) {
          result.orgId = outcome.orgId;
        }
        this.surfaceFailure(result);
        return result;
      }

      // Capture the provisioned org's IDs now so a throw in the URL/frontdoor
      // resolution below (which lands in the catch) can still stamp them. `orgId`
      // is always present on a prepared record; `sourceOrgId` may be undefined.
      sourceOrgId = outcome.handle.record.sourceOrgId;
      orgId = outcome.handle.record.orgId;

      // Final dynamic stage — always runs once org setup succeeds. The planner
      // knows its precomputed index/total (M), so the stepper completes instead
      // of hanging on the last setup stage.
      outcome.handle.stagePlanner.reportFinal();

      const orgUtils = new OrgUtilsImpl(outcome.handle.connection, this.logger.child(plugin.metadata.id));
      const relativeUrl = await this.ui.withProgress('Grabbing the metadata URL...', () =>
        plugin.getMetadataUIURL(orgUtils, filePath, this.projectFiles)
      );
      const frontdoorUrl = await this.ui.withProgress('Opening org in browser...', () =>
        orgUtils.getFrontdoorUrl(relativeUrl)
      );
      // Surface the run's org IDs (source/sandbox + minted preview org) so a
      // host can stamp them on outcome telemetry for support triage.
      return {
        status: 'ok',
        frontdoorUrl,
        sourceOrgId,
        orgId
      };
    } catch (error) {
      // Log the original throwable before mapping: a step-originated failure
      // already logged itself, but an unexpected throw here (or a non-Error
      // value) would otherwise leave the cause recorded nowhere.
      this.logger.error('Preview pipeline threw', error);
      const result = toFailedResult(error);
      // A throw after a successful provision (URL/frontdoor mint) still knows the
      // run's org IDs, so stamp them here too — otherwise a post-provision failure
      // would be the one failure path that loses both, even though the org exists.
      if (sourceOrgId) {
        result.sourceOrgId = sourceOrgId;
      }
      if (orgId) {
        result.orgId = orgId;
      }
      this.surfaceFailure(result);
      return result;
    }
  }

  /**
   * Provision (or reuse) a preview org for the project WITHOUT deploying.
   *
   * Runs only the get-or-create step of the pipeline, so a host can get the
   * ~15-30 min org clone out of the way early (e.g. at project creation) and let
   * two independent callers — a UI and an agent, keyed by the same project —
   * rendezvous on ONE org. Returns the persisted {@link PreviewOrgRecord} (identity
   * + lifecycle flags); no connection or token is surfaced.
   *
   * Note the org clone, not its token, is what this warms: preview JWTs are
   * short-lived and re-minted on the next reuse, so a later `deploy`/`resolveAppUrl`
   * still re-fetches a fresh token from the org's `PreviewOrgInfo` record.
   */
  async provision(): Promise<PreviewProvisionResult> {
    try {
      const outcome = await this.orchestrator.setupPreviewOrg(false, undefined, StepName.GetOrCreateOrg);
      if (!outcome.ok) {
        return toFailedResult(outcome.error, 'org-setup-failed');
      }
      return { status: 'ok', record: outcome.handle.record };
    } catch (error) {
      const result = toFailedResult(error);
      this.ui.showError(`Provision failed: ${result.reason}`);
      return result;
    }
  }

  /**
   * Provision/reuse the preview org and deploy the project's metadata to it
   * (assigning permsets when the file's plugin opts in), WITHOUT minting a launch
   * URL. This is the atomic `preview()` pipeline minus the final URL mint — use
   * {@link resolveAppUrl} afterward to get a launch URL. Splitting the two lets a
   * host insert work between provisioning and deploy (e.g. a front-end build) and
   * lets a UI and an agent drive deploys against the same shared org.
   *
   * Deploy is idempotent on the record's `isDeploymentDone` flag (reset via
   * {@link markDirty}), matching `preview()` — an unchanged re-deploy short-circuits.
   */
  async deploy({ filePath, seedData }: { filePath: string; seedData?: SeedDataOptions }): Promise<PreviewDeployResult> {
    const plugin = this.findPlugin(filePath);
    if (!plugin) {
      this.ui.showError('No preview plugin handles this file');
      return { status: 'no-plugin' };
    }

    try {
      // Full chain (get-or-create → deploy → assign) but NO URL mint. Mirrors
      // preview()'s assignPermsets decision so a standalone deploy can't diverge
      // from the atomic path's org-preparation behavior.
      const assignPermsets = plugin.metadata.assignPermsets ?? false;
      const stepConfigs = toSeedStepConfigs(seedData);
      const outcome = stepConfigs
        ? await this.orchestrator.setupPreviewOrg(assignPermsets, stepConfigs)
        : await this.orchestrator.setupPreviewOrg(assignPermsets);
      if (!outcome.ok) {
        // Thread the failing step's message/detail/fixable through (mirroring
        // runPreview): the deploy step carries the raw DeployResult as `error`
        // (not an Error), so without `outcome.reason` the surfaced reason would
        // fall back to the generic sentinel. The component-failure summary rides
        // through as `outcome.detail` (a per-line chain).
        return toFailedResult(outcome.error, outcome.reason ?? 'deploy-failed', outcome.detail, outcome.fixable);
      }
      return { status: 'ok' };
    } catch (error) {
      const result = toFailedResult(error);
      this.ui.showError(`Deploy failed: ${result.reason}`);
      return result;
    }
  }

  /**
   * Resolve the deployed app's launch URL(s) for an EXISTING preview org at read
   * time, WITHOUT deploying. Reuses (NEVER creates — a missing org is a failure,
   * not a silent 15-30 min reprovision) the project's org, asks the file's plugin
   * for the stable launch URL live from that org, and best-effort mints a fresh
   * auto-authenticating frontdoor link into it.
   *
   *  - `{ status: 'ok', appUrl, frontdoorUrl? }` — `appUrl` is the stable URL;
   *    `frontdoorUrl` is present only when the session mint succeeded.
   *  - `{ status: 'no-plugin' }` — no plugin handles the file.
   *  - `{ status: 'failed', ... }` — no reusable org (nothing deployed to
   *    resolve), or the URL couldn't be resolved from the org.
   */
  async resolveAppUrl({ filePath }: { filePath: string }): Promise<PreviewAppUrlResult> {
    const plugin = this.findPlugin(filePath);
    if (!plugin) {
      this.ui.showError('No preview plugin handles this file');
      return { status: 'no-plugin' };
    }

    try {
      // Reuse ONLY. Going through the orchestrator's getOrCreateOrg step would
      // fall through to createOrg() when no live record exists, silently kicking
      // off an org clone just to read a URL. `getExistingPreviewOrg` runs only
      // the reuse loop and returns undefined when nothing is reusable — which we
      // surface as a failure (there is nothing deployed to resolve).
      const { handle } = await this.orgManager.getExistingPreviewOrg();
      if (!handle) {
        const reason = 'No existing preview org to resolve a URL from; deploy first';
        this.ui.showError(reason);
        return { status: 'failed', reason };
      }

      const orgUtils = new OrgUtilsImpl(handle.connection, this.logger.child(plugin.metadata.id));
      const appUrl = await this.ui.withProgress('Grabbing the metadata URL...', () =>
        plugin.getMetadataUIURL(orgUtils, filePath, this.projectFiles)
      );

      // Best-effort auto-auth: a preview org the user has no credentials for is
      // unusable without it, but a host can still open `appUrl` and authenticate
      // normally, so a mint failure must NOT fail the whole resolve.
      let frontdoorUrl: string | undefined;
      try {
        frontdoorUrl = await this.ui.withProgress('Minting an auto-auth link...', () =>
          orgUtils.getFrontdoorUrl(appUrl)
        );
      } catch (mintError) {
        this.logger.info('Frontdoor mint unavailable; returning stable appUrl without auto-auth', {
          reason: messageOf(mintError)
        });
      }

      return { status: 'ok', appUrl, frontdoorUrl };
    } catch (error) {
      const result = toFailedResult(error);
      this.ui.showError(`Resolve app URL failed: ${result.reason}`);
      return result;
    }
  }

  /**
   * Surface a pipeline failure through the host's error channel — but ONLY when
   * the host does not render failures in its own surface. A host that advertises
   * {@link IUIService.rendersPreviewFailures} (e.g. VS Code's in-panel error
   * state) opts out here so the failure isn't double-surfaced; a host that omits
   * the flag (web/server) still gets the toast so it never goes dark. This is the
   * single, centralized failure-surfacing point — steps only log and return their
   * failure result; the `no-plugin` message is surfaced separately and un-gated
   * (it has no in-panel equivalent).
   */
  private surfaceFailure(result: Extract<PreviewResult, { status: 'failed' }>): void {
    if (!this.ui.rendersPreviewFailures) {
      this.ui.showError(result.reason);
    }
  }

  /** Mark every preview org for the current source org as needing redeploy. */
  async markDirty(): Promise<void> {
    await this.orgManager.markPreviewOrgDirty();
  }

  /**
   * Delete every preview org for the current source org. Returns the number of
   * preview orgs torn down (`count`, 0 when there were none) so a host can record
   * that a file delete invalidated the reusable org — the next preview then pays
   * the full fresh-provisioning cost instead of a near-instant reuse — plus the
   * resolved `sourceOrgId` so the host can attribute the teardown to that org.
   */
  async deleteAll(): Promise<{ count: number; sourceOrgId?: string }> {
    return this.orgManager.deleteAllPreviewOrgs();
  }

  /**
   * Whether a non-expired preview org already exists for the current source org +
   * project (expiry-only; no network round-trip). See
   * {@link OrgManager.hasValidPreviewOrg} for the false-positive tradeoff.
   */
  async hasValidPreviewOrg(): Promise<boolean> {
    return this.orgManager.hasValidPreviewOrg();
  }
}
