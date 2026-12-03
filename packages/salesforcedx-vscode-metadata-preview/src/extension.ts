import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { Org } from '@salesforce/core';
import {
  PreviewEngine,
  getAllPlugins,
  type PreviewContext,
  type PreviewFailure,
  type PreviewResult,
  type ITelemetry
} from '@salesforce/metadata-preview-core';
import { VSCodePreviewStorage } from './adapters/vscodePreviewStorage';
import { VSCodeProjectFiles, getPackageDirectories, getProjectRoot } from './adapters/vscodeProjectFiles';
import { VSCodeLogger } from './adapters/vscodeLogger';
import { VSCodeUIService } from './adapters/vscodeUIService';
import { PreviewLoadingPanel } from './webview/previewLoadingPanel';
import { mapErrorView, type ErrorView } from './webview/previewErrorView';
import { buildFixRequest } from './agentforceVibes/fixPrompt';
import {
  TOO_OLD_MESSAGE,
  VibesFixClient,
  getAfvAvailability,
  getAfvVersion,
  type HandOffOutcome
} from './agentforceVibes/vibesFixClient';
import { toWorkspacePath } from './agentforceVibes/workspacePath';
import { CONFIG_SECTION, FIX_WITH_VIBES_SETTING, SEED_DATA_SETTING } from './constants/constants';
import { CoreExtensionService } from './services/coreExtensionService';
import { VSCodeTelemetryProvider } from './telemetry/vscodeTelemetryProvider';
import { TelemetryEvent } from './telemetry/sanitize';
import { createSeedPlanMatcher } from './seedPlanPath';

let outputChannel: vscode.OutputChannel | undefined;
let isExecuting = false;

/**
 * The telemetry sink for the whole extension. Assigned synchronously in
 * {@link activate} to a {@link VSCodeTelemetryProvider}, which no-ops every call
 * until {@link bootstrapTelemetry} finishes loading Core (and stays no-op if the
 * user has opted out). Emit sites use `telemetry?.…` so a not-yet-assigned or
 * disposed sink is a safe no-op — telemetry never breaks a preview.
 */
let telemetry: ITelemetry | undefined;

/**
 * Whether the "Fix with Vibes" affordance is enabled, read from the
 * `salesforce.metadataPreview.enableFixWithVibes` setting (default `false`).
 * The feature is dark-launched: the setting is not declared in the manifest
 * (invisible in the Settings UI), so this stays `false` unless an internal user
 * opts in by hand-editing settings.json. Read per-failure rather than cached at
 * activation so a settings.json toggle takes effect on the next preview without
 * a window reload.
 */
const isFixWithVibesEnabled = (): boolean =>
  vscode.workspace.getConfiguration(CONFIG_SECTION).get<boolean>(FIX_WITH_VIBES_SETTING, false);

/**
 * Whether sample-data seeding is on, from the `salesforce.metadataPreview.seedDataEnabled`
 * setting (default `true`). Read per preview so a toggle applies to the next run.
 */
const isSeedDataEnabled = (): boolean =>
  vscode.workspace.getConfiguration(CONFIG_SECTION).get<boolean>(SEED_DATA_SETTING, true);

/**
 * A stable, non-identifying project key: the SHA-256 of the open workspace
 * root path. A one-way hash (never reversible to the folder name/username), so
 * it is safe to stamp on every telemetry event as a correlation key that ties a
 * customer's events together for support triage WITHOUT leaking the path. Also
 * used to scope preview-org reuse to `(sourceOrgId, projectId)`. `undefined`
 * when no folder is open.
 */
const computeProjectId = (): string | undefined => {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  return workspaceRoot ? createHash('sha256').update(workspaceRoot).digest('hex') : undefined;
};

/**
 * Build the {@link PreviewContext} the engine needs at activation time.
 * VS Code: source connection comes from the user's currently authenticated
 * default org. App Studio's adapter would build this from request-scoped
 * alias resolution — same shape, different lookup path.
 */
const buildVSCodeContext = (
  channel: vscode.OutputChannel,
  ui: VSCodeUIService,
  projectId: string | undefined,
  telemetrySink?: ITelemetry
): PreviewContext => {
  const logger = new VSCodeLogger(channel);
  return {
    storage: new VSCodePreviewStorage(logger),
    projectFiles: new VSCodeProjectFiles(logger),
    getSourceConnection: async () => (await Org.create()).getConnection(),
    ui,
    logger,
    projectId,
    // Telemetry seam: core emits per-step timing + deploy-scale events through
    // this today; richer per-stage spans can be layered on later with no
    // contract change.
    telemetry: telemetrySink
  };
};

/**
 * Initialize telemetry after synchronous activation. Fire-and-forget and fully
 * guarded: it finds/activates the Salesforce Core extension, and only once that
 * succeeds does the provider actually publish. On failure (Core missing/old, or
 * anything else) it degrades to "no telemetry" and never rejects — activation
 * must not depend on it. `activationStart` lets us report end-to-end activation
 * cost (from {@link activate} entry to telemetry-ready).
 */
async function bootstrapTelemetry(
  context: vscode.ExtensionContext,
  channel: vscode.OutputChannel,
  activationStart: number
): Promise<void> {
  try {
    CoreExtensionService.setLogger(new VSCodeLogger(channel));
    await CoreExtensionService.loadDependencies(context);

    // Core is loaded; the provider now publishes. Emit the activation snapshot.
    telemetry?.sendEvent(TelemetryEvent.Activated, undefined, {
      pluginCount: getAllPlugins().length,
      activationTimeMs: Date.now() - activationStart
    });
    telemetry?.sendEvent(TelemetryEvent.SettingsSnapshot, {
      enableFixWithVibes: String(isFixWithVibesEnabled())
    });

    // Report toggles of the one non-identifying setting we expose.
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration(`${CONFIG_SECTION}.${FIX_WITH_VIBES_SETTING}`)) {
          telemetry?.sendEvent(TelemetryEvent.SettingsChanged, {
            settingKey: FIX_WITH_VIBES_SETTING,
            newValue: String(isFixWithVibesEnabled())
          });
        }
      })
    );
  } catch (error) {
    // Degrade to no telemetry; leave a breadcrumb for diagnosis.
    channel.appendLine(`Telemetry unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Resolve the path of the file the user is acting on: the URI from the
 * command invocation if present, otherwise the active text editor's file.
 */
const getActiveFilePath = (uri?: vscode.Uri): string | undefined =>
  uri?.fsPath ?? vscode.window.activeTextEditor?.document.uri.fsPath;

/**
 * Optional invocation descriptor a PROGRAMMATIC caller (e.g. Agentforce Vibes)
 * passes as the preview command's second argument to attribute where the
 * preview was started from. A native VS Code menu may pass VS Code's own context
 * object but never a `{ source, trigger }` descriptor, so native invocations are
 * inferred from URI presence instead (see {@link resolveInvocation}).
 *
 * The accepted low-cardinality values are:
 *   source:  'vscode-ui' | 'agentforce-vibes'
 *   trigger: 'editor-button' | 'command-palette' | 'agent-tool'
 *          | 'preview-org-button' | 'validate-in-preview'
 */
interface PreviewInvocation {
  source?: string;
  trigger?: string;
}

/** Allowlist of accepted `source` values; anything else buckets to `unknown`. */
const PREVIEW_SOURCES = new Set(['vscode-ui', 'agentforce-vibes']);
/** Allowlist of accepted `trigger` values; anything else buckets to `unknown`. */
const PREVIEW_TRIGGERS = new Set([
  'editor-button', // vscode-ui: the "Preview in Org" editor-title button (carries a file)
  'command-palette', // vscode-ui: the Command Palette (no file)
  'agent-tool', // afv: the agent's preview-org tool
  'preview-org-button', // afv: the "Create Preview Org" / "Open Preview Org" row (one row, two states)
  'validate-in-preview' // afv: the "Validate in Preview" file chip
]);

/**
 * True when a PROGRAMMATIC caller supplied the invocation descriptor. This is a
 * RUNTIME SHAPE check, not a type check: PreviewInvocation is a compile-time type
 * only, so a `vscode.commands.executeCommand` caller can hand any runtime value as
 * the second argument. A real descriptor is a non-null object carrying a `source`
 * or `trigger` key. A native VS Code menu invocation may carry VS Code's own
 * context object (such as `{ groupId, editorIndex }` from the editor-title button)
 * but never a `{ source, trigger }` descriptor, so that object (along with null and
 * primitives) is treated as native and the surface is inferred from URI presence in
 * {@link resolveInvocation}. Shared by the file-path resolution and
 * {@link resolveInvocation} so the two can never disagree on that boundary.
 */
const isProgrammatic = (invocation: unknown): invocation is PreviewInvocation =>
  typeof invocation === 'object' && invocation !== null && ('source' in invocation || 'trigger' in invocation);

/**
 * Resolve the low-cardinality `{ source, trigger }` to stamp on preview
 * telemetry. A programmatic caller's descriptor wins when present, but each
 * field is validated against a fixed allowlist so a foreign caller can NEVER
 * inject free text; an off-list (or partial) descriptor buckets to `unknown`.
 * With no `{ source, trigger }` descriptor (every native VS Code menu path,
 * which may carry VS Code's own context object but never that descriptor) we
 * infer the surface from the URI: the editor-title button supplies one, the
 * command palette does not.
 */
const resolveInvocation = (uri: vscode.Uri | undefined, invocation: unknown): { source: string; trigger: string } => {
  if (isProgrammatic(invocation)) {
    return {
      source: PREVIEW_SOURCES.has(invocation.source as string) ? (invocation.source as string) : 'unknown',
      trigger: PREVIEW_TRIGGERS.has(invocation.trigger as string) ? (invocation.trigger as string) : 'unknown'
    };
  }
  return { source: 'vscode-ui', trigger: uri !== undefined ? 'editor-button' : 'command-palette' };
};

/** What the panel says while a hand-off to Agentforce Vibes is in flight. */
const NOTICE_SENDING = 'Sending the errors to Agentforce Vibes...';

/** What the panel says once the hand-off is delivered. The agent may run the preview itself; if not, the user does. */
const NOTICE_HANDED_OFF =
  'Sent to Agentforce Vibes. Review and approve its changes in the chat, then preview again if the agent has not.';
const NOTICE_UNEXPECTED = 'Fix with Vibes hit an unexpected problem. Try again.';

/**
 * Fit the "Fix with Vibes" button to what is known about Agentforce Vibes before
 * any click. Not installed: the button is removed, as when the setting is off.
 * Installed but too old: the button is shown disabled with the update instructions
 * beneath it. Anything else is left alone; readiness is only found out when the
 * user clicks.
 */
const withAfvAvailability = (view: ErrorView): ErrorView => {
  if (!view.showFixWithVibes) {
    return view;
  }
  switch (getAfvAvailability()) {
    case 'not-installed':
      return { ...view, showFixWithVibes: false };
    case 'too-old':
      return { ...view, fixState: 'unavailable', notice: TOO_OLD_MESSAGE };
    default:
      return view;
  }
};

/** Telemetry properties for one hand-off. Enums, booleans and a published version only; never text. */
const handOffProperties = (outcome: HandOffOutcome): Record<string, string> => {
  const afvVersion = getAfvVersion();
  return {
    outcome: outcome.delivered ? 'delivered' : 'failed',
    ...(outcome.delivered ? {} : { reason: outcome.reason }),
    ...(!outcome.delivered && outcome.rejectCode ? { rejectCode: outcome.rejectCode } : {}),
    ...(!outcome.delivered && outcome.deferReason ? { deferReason: outcome.deferReason } : {}),
    isContinuation: String(outcome.isContinuation),
    freshRetry: String(outcome.freshRetry),
    ...(afvVersion ? { afvVersion } : {})
  };
};

/** True for the previewer's own `.seed-plan/` files, which must not mark the org dirty. */
const seedPlanMatcher = createSeedPlanMatcher(getProjectRoot);
const isSeedPlan = seedPlanMatcher.isSeedPlan;

export function activate(context: vscode.ExtensionContext): void {
  const activationStart = Date.now();
  outputChannel = vscode.window.createOutputChannel('Metadata Preview');

  // Computed once here so it can seed the telemetry default below and the
  // engine's org-reuse scope. `undefined` (no folder open) omits the default
  // rather than stamping an empty value.
  const projectId = computeProjectId();

  // Construct the telemetry sink synchronously so every command handler closes
  // over a live reference. It no-ops until Core is loaded by the fire-and-forget
  // bootstrap below (and stays no-op if the user opted out). `projectId` seeds
  // `defaultProps` so it merges into every event, host and core.
  telemetry = new VSCodeTelemetryProvider({
    logger: new VSCodeLogger(outputChannel),
    defaultProps: projectId ? { projectId } : {}
  });

  const uiService = new VSCodeUIService();
  const engine = new PreviewEngine(buildVSCodeContext(outputChannel, uiService, projectId, telemetry));

  // Telemetry init depends on `context.extension` (extension name + Core
  // handshake). It's always present in real VS Code; guarding it also keeps
  // activation side-effect-free under unit tests that stub a bare context.
  if (context.extension) {
    void bootstrapTelemetry(context, outputChannel, activationStart);
  }

  // The single owning reference to the currently-live preview panel, kept across
  // command invocations (per the error-state lifecycle plan). It survives the
  // failed path — where the panel is intentionally NOT disposed so the user can
  // retry — so a fresh invocation (or a retry-to-success) can still dispose it.
  // Kept in sync with `uiService.setPanel` (which the core uses for `reportStage`).
  let currentPanel: PreviewLoadingPanel | undefined;

  // "Fix with Vibes" state. The client owns the one AFV conversation per fix loop
  // (it outlives a single command invocation, so a later preview that fails again
  // keeps talking to the same agent thread); it is reset when a preview succeeds.
  const vibes = new VibesFixClient({ logger: new VSCodeLogger(outputChannel) });
  // Numbers every preview run as it starts, so a hand-off can tell which runs began after it.
  let runsStarted = 0;
  // Set once a hand-off is delivered: which preview it was for, and how many runs
  // had started by then. The next run of that same preview that starts afterwards
  // (the user's, or the agent's previewOrg tool) is attributed to it in telemetry.
  let fixDelivered: { filePath: string | undefined; afterRun: number } | undefined;
  // Cancels the hand-off in flight, if it has not reached AFV yet.
  let fixAbort: AbortController | undefined;

  // The user started another preview or the extension is going away: stop the
  // hand-off before it reaches AFV. Closing the tab does not (see `onDidUserClose`).
  const cancelFix = (): void => {
    fixAbort?.abort();
  };

  // Tear down the live panel and clear both owning references. Idempotent and a
  // no-op when nothing is live; safe to call from the command top, the terminal
  // ok/no-plugin branches, and the defensive `finally`.
  const closePanel = (): void => {
    currentPanel?.dispose();
    currentPanel = undefined;
    uiService.setPanel(undefined);
    cancelFix();
  };
  // A hand-off still in flight must not reach AFV after the extension is gone.
  context.subscriptions.push({ dispose: cancelFix });

  // Register the preview command. Engine.preview() handles plugin lookup,
  // org setup (or creation), deploy, permset assignment, and frontdoor URL
  // resolution; we open a loading panel that renders the pipeline's dynamic
  // "Stage N of M" progress, then hand off to Simple Browser on success. On a
  // pipeline `failed` we transition that SAME panel in place to a rich error
  // state with a "Try Again" button, rather than tearing it down into a toast.
  // A no-file invocation (no URI, no active editor) is NOT an error: the engine
  // selects the home plugin and opens the org's home page. The callback returns
  // its first PreviewResult so a programmatic caller learns the outcome.
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'sf.metadata.preview',
      async (uri?: vscode.Uri, invocation?: unknown): Promise<PreviewResult | undefined> => {
        if (isExecuting) {
          telemetry?.sendEvent(TelemetryEvent.ConcurrentRefused);
          await vscode.window.showInformationMessage('Preview is already in progress');
          // The ONLY undefined return: a concurrent invocation is refused before
          // any preview runs, so there is no PreviewResult to hand back.
          return;
        }
        isExecuting = true;
        // Concurrency safety: dispose any prior loading/error panel and clear the
        // owning references before starting a new preview so panels don't leak.
        // (An error panel retained from a previous invocation is disposed here.)
        closePanel();
        // Whether the retained-error path claimed the panel; when true the
        // defensive `finally` must NOT tear it down.
        let retained = false;
        try {
          // The URI slot is authoritative for a PROGRAMMATIC caller: no URI means
          // "open the org home page" (AFV's preview-org row), a URI means that
          // file. The active-editor fallback is for descriptor-less NATIVE menu
          // surfaces only, so it must never substitute a focused file here.
          const filePath = isProgrammatic(invocation) ? uri?.fsPath : getActiveFilePath(uri);
          // A fixed catalog ID (e.g. `salesforce.flow`) or, for a no-file
          // invocation, the home plugin the engine will select. Never derived
          // from the filename/path. `undefined` (unsupported file) is omitted.
          const pluginId = filePath ? engine.findPlugin(filePath)?.metadata.id : 'salesforce.home';

          // Where the preview was started from. From a programmatic caller's
          // (allowlisted) descriptor, else inferred from URI presence for the
          // native menu surfaces. Both fields are low-cardinality enums.
          const { source, trigger } = resolveInvocation(uri, invocation);

          telemetry?.sendEvent(TelemetryEvent.Requested, {
            hasUri: String(uri !== undefined),
            hasFile: String(filePath !== undefined),
            source,
            trigger,
            ...(pluginId ? { pluginId } : {})
          });

          // Emit the terminal outcome of a run. Carries only classifiers — never
          // `reason` / `detail` / `frontdoorUrl`. `durationMs` is high-signal
          // because org provisioning can take 15-30 min.
          const emitCompleted = (result: PreviewResult, isRetry: boolean, startedAt: number, run: number): void => {
            const properties: Record<string, string> = {
              status: result.status,
              isRetry: String(isRetry),
              source,
              trigger
            };
            // Present only on the first run of the same preview that started after a
            // hand-off was delivered (the user's, or the agent's previewOrg tool), so
            // Fix with Vibes can be measured by what happened next without a new event.
            // A run of another file, or one already under way when the hand-off landed,
            // is not its result. Any success also ends the loop.
            if (fixDelivered && fixDelivered.filePath === filePath && run > fixDelivered.afterRun) {
              properties.afterFixWithVibes = 'true';
              fixDelivered = undefined;
            } else if (result.status === 'ok') {
              fixDelivered = undefined;
            }
            if (pluginId) {
              properties.pluginId = pluginId;
            }
            // Non-personal org IDs for support triage: `sourceOrgId` once the
            // source org resolved (so it rides an early failure too), `orgId`
            // once a preview org existed. Absent for `no-plugin`.
            if ('sourceOrgId' in result && result.sourceOrgId) {
              properties.sourceOrgId = result.sourceOrgId;
            }
            if ('orgId' in result && result.orgId) {
              properties.orgId = result.orgId;
            }
            if (result.status === 'failed') {
              if (result.code) {
                properties.code = result.code;
              }
              if (result.errorCode) {
                // `errorCode` is a server-originated Salesforce StatusCode passthrough.
                // It is an UPPER_SNAKE enum by contract, but gate on that SHAPE so a
                // contract violation can never emit free-text: anything else buckets to
                // OTHER. (`code` is our own local enum, so it needs no such guard.)
                properties.errorCode = /^[A-Z0-9_]+$/.test(result.errorCode) ? result.errorCode : 'OTHER';
              }
              if (result.retryable !== undefined) {
                properties.retryable = String(result.retryable);
              }
              if (result.fixable !== undefined) {
                properties.fixable = String(result.fixable);
              }
            }
            telemetry?.sendEvent(TelemetryEvent.Completed, properties, { durationMs: Date.now() - startedAt });
          };

          // Open the loading panel BEFORE running the pipeline so the user sees
          // immediate, structured progress (the core reports stages into it).
          const panel = PreviewLoadingPanel.create(context);
          currentPanel = panel;
          uiService.setPanel(panel);

          // The user can close the "Preview" tab while the pipeline is still
          // running (org create/deploy continues in the background). Treat that
          // as an abort of the UI: clear the owning references so a later stage/
          // error post isn't routed at a dead panel and a fresh invocation isn't
          // wedged. The panel already no-ops its own webview touches post-close;
          // this keeps the host's `currentPanel`/`uiService` in sync. `retained`
          // is set so the `finally` doesn't try to re-dispose the closed panel.
          panel.onDidUserClose(() => {
            if (currentPanel === panel) {
              currentPanel = undefined;
              uiService.setPanel(undefined);
              // A hand-off the user asked for still goes through: its result shows
              // in the Agentforce Vibes chat (the closed panel ignores updates).
              retained = true;
              telemetry?.sendEvent(TelemetryEvent.PanelClosedByUser);
            }
          });

          // Route a PreviewResult onto the panel:
          //  - ok:        dispose + clear (BEFORE the async Simple Browser handoff,
          //               so a rejecting handoff can't double-dispose), then hand off.
          //  - failed:    keep the panel open and swap it to the error state; leave
          //               it as the live `currentPanel` so a fresh invocation (or a
          //               retry-to-success) still disposes it.
          //  - no-plugin: dispose + clear (the engine already toasted the message).
          const handleResult = async (result: Awaited<ReturnType<typeof engine.preview>>): Promise<void> => {
            if (result.status === 'ok') {
              closePanel();
              // The preview works again, so the fix loop (if any) is over: the next
              // failure starts a new agent conversation.
              vibes.resetConversation();
              await vscode.commands.executeCommand('simpleBrowser.show', result.frontdoorUrl);
              return;
            }
            if (result.status === 'failed') {
              retained = true;
              // "Fix with Vibes" is gated by a VS Code setting (default off). When
              // enabled, the button renders only for a fixable deploy failure
              // (mapErrorView keys `showFixWithVibes` off `fixable` AND the flag),
              // so the wired callbacks are unreachable for non-deploy failures; when
              // disabled, the callbacks are omitted entirely and the button never
              // shows. Read per-failure so a settings toggle applies next preview.
              // The button is then fitted to Agentforce Vibes itself: removed when it
              // is not installed, disabled when it is too old.
              const view = withAfvAvailability(mapErrorView(result, isFixWithVibesEnabled()));
              const fixable = view.showFixWithVibes === true;
              panel.showError(view, onRetry, fixable ? () => void runFix(result) : undefined);
              return;
            }
            // 'no-plugin' falls through: the engine already toasted; dispose.
            closePanel();
          };

          // Hand a fixable deploy failure to Agentforce Vibes. Never rejects: every
          // outcome ends up in the panel notice, so the button can never stay stuck on
          // "sending". The agent is asked to run the preview itself (previewOrg); if it
          // cannot, the user previews again once the fixes are in. A panel that has
          // closed in the meantime ignores the updates.
          const runFix = async (failure: PreviewFailure): Promise<void> => {
            const abort = new AbortController();
            fixAbort = abort;
            panel.updateErrorView({ fixState: 'sending', notice: NOTICE_SENDING });
            const startedAt = Date.now();
            try {
              const request = buildFixRequest(failure, { toDisplayPath: toWorkspacePath, previewedFile: filePath });
              const outcome = await vibes.handOff(request, failure.sourceOrgId, abort.signal);
              // Counts and enums only: never the prompt, the context, or any path.
              telemetry?.sendEvent(TelemetryEvent.FixWithVibesInvoked, handOffProperties(outcome), {
                failureCount: request.failureCount,
                contextLength: request.context.length,
                attempts: outcome.attempts,
                durationMs: Date.now() - startedAt
              });
              // Recorded even when the panel has closed: the agent is working on it
              // regardless, and the next run of this preview is still its result.
              if (outcome.delivered) {
                fixDelivered = { filePath, afterRun: runsStarted };
              }
              if (!outcome.delivered) {
                // Too old is permanent, so it reads as the disabled button the pre-click
                // check shows; the other failures are worth trying again.
                panel.updateErrorView({
                  fixState: outcome.reason === 'too-old' ? 'unavailable' : 'idle',
                  notice: outcome.userMessage
                });
                return;
              }
              panel.updateErrorView({ fixState: 'handedOff', notice: NOTICE_HANDED_OFF });
            } catch (error) {
              telemetry?.sendException(TelemetryEvent.PipelineError, error, { phase: 'fix' });
              panel.updateErrorView({ fixState: 'idle', notice: NOTICE_UNEXPECTED });
            } finally {
              if (fixAbort === abort) {
                fixAbort = undefined;
              }
            }
          };

          // Re-run the SAME preview end-to-end when the user clicks "Try Again".
          // Reentrancy-guarded on `isExecuting` (mirroring the command) so a click
          // while a preview is in flight is a no-op; re-enters the identical
          // ok/failed/no-plugin handling on the SAME panel.
          const onRetry = (): void => {
            if (isExecuting) {
              return;
            }
            isExecuting = true;
            // A hand-off still in flight must not repaint the screen this retry replaces.
            cancelFix();
            telemetry?.sendEvent(TelemetryEvent.RetryInvoked, pluginId ? { pluginId } : undefined);
            // Swap the panel out of the error state and back to the loading
            // stepper BEFORE the (awaited) re-run begins. Otherwise the error
            // screen stays frozen for the whole retry: the error document's
            // listener ignores the pipeline's stage posts, so the user sees no
            // change even though work is happening. showLoading re-renders the
            // loading document, whose stage listener then drives the stepper.
            panel.showLoading();
            void (async () => {
              const startedAt = Date.now();
              const run = ++runsStarted;
              try {
                const retryResult = await engine.preview({ filePath, seedData: { enabled: isSeedDataEnabled() } });
                // Record completion AFTER the handoff (see the command path): a
                // rejecting ok-branch handoff must not leave a successful
                // completion for a preview the user never reached.
                await handleResult(retryResult);
                emitCompleted(retryResult, true, startedAt, run);
              } catch (error) {
                telemetry?.sendException(TelemetryEvent.PipelineError, error, { phase: 'retry' });
                // This retry runs in a void-invoked IIFE, so — unlike the command
                // path, whose rejection reaches VS Code's dispatcher — a throw here
                // would float unobserved. `engine.preview` maps its own failures to
                // a PreviewResult; the realistic throw is the ok-branch Simple
                // Browser hand-off rejecting AFTER the panel was already disposed.
                // Log the detail and surface a toast so a failed retry is never
                // silent (the panel is gone; the user would otherwise get nothing).
                // Fire-and-forget the toast: it resolves only on user dismissal, so
                // awaiting it would hold `isExecuting` true until then and wedge the
                // next preview.
                outputChannel?.appendLine(
                  `Preview retry failed to open: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
                );
                void vscode.window.showErrorMessage('Preview could not be opened. Please try again.');
              } finally {
                isExecuting = false;
              }
            })();
          };

          const startedAt = Date.now();
          const run = ++runsStarted;
          const result = await engine.preview({ filePath, seedData: { enabled: isSeedDataEnabled() } });
          // Record the terminal outcome AFTER the browser handoff, not before:
          // the ok-branch's `simpleBrowser.show` can reject, and emitting first
          // would leave a `status:'ok'` completion for a preview the user never
          // actually reached, inflating the success rate. On that reject
          // `handleResult` throws to the catch below (which records the
          // pipelineError) and no `completed` event is emitted for the run.
          await handleResult(result);
          emitCompleted(result, false, startedAt, run);
          // Hand the first PreviewResult back to a programmatic caller (e.g. an
          // executeCommand<PreviewResult> consumer) alongside the UI side effects.
          // The returned promise carries the FIRST result only; a later onRetry
          // result runs after this await settles and is out of the return channel.
          // When filePath is undefined, `result` is the home-page preview, never
          // undefined.
          return result;
        } catch (error) {
          // The realistic throw is the ok-branch Simple Browser hand-off
          // rejecting. `emitCompleted` runs only AFTER a successful handoff, so no
          // `status:'ok'` completion was recorded for this run; record the
          // pipeline error (sanitized) then rethrow so the command's rejection
          // still reaches VS Code's dispatcher unchanged.
          telemetry?.sendException(TelemetryEvent.PipelineError, error, { phase: 'command' });
          throw error;
        } finally {
          // Defensive single dispose: guarantees the "no infinite spinner"
          // invariant holds even if `engine.preview` (or code before result
          // handling) throws. Skipped on the retained-error path so the error state
          // survives; a no-op once a terminal branch already closed the panel.
          // `isExecuting` is ALWAYS reset — even when the error panel stays open —
          // so Retry and a fresh invocation aren't wedged.
          if (!retained) {
            closePanel();
          }
          isExecuting = false;
        }
      }
    )
  );

  // A programmatic-only probe (no palette entry — `when: false` in package.json)
  // so a caller can gate a per-file "preview in an org" action. A thin,
  // side-effect-free wrapper over engine.findPlugin keyed off the argument path
  // (not the active editor). The empty/non-string guard returns false without
  // probing so a bad caller argument can't throw inside the glob matcher.
  context.subscriptions.push(
    vscode.commands.registerCommand('sf.metadata.preview.isSupported', (filePath: string): boolean => {
      if (typeof filePath !== 'string' || filePath.length === 0) {
        // A programmatic caller passed no/empty path. Return false rather than
        // probe, but leave a breadcrumb so the bad call site is diagnosable.
        outputChannel?.appendLine(`isSupported called with a non-usable path argument: ${JSON.stringify(filePath)}`);
        return false;
      }
      return engine.findPlugin(filePath) !== undefined;
    })
  );

  // A programmatic-only probe (no palette entry — `when: false` in package.json)
  // so a caller can seed its own preview-org UI as "openable" when a reusable org
  // already exists, without a network round-trip. Returns an OBJECT, not a bare
  // boolean, so the wire contract can grow (e.g. `expiresAt?`, `orgId?`) later
  // without breaking a consumer's `typeof result.hasValidOrg === 'boolean'`.
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'sf.metadata.preview.hasValidOrg',
      async (): Promise<{ hasValidOrg: boolean }> => ({ hasValidOrg: await engine.hasValidPreviewOrg() })
    )
  );

  // Editor-button context key — controls when the "Preview in Org" title
  // button appears.
  const updateContext = (editor: vscode.TextEditor | undefined): void => {
    const supported = !!(editor?.document.uri.fsPath && engine.findPlugin(editor.document.uri.fsPath));
    void vscode.commands.executeCommand('setContext', 'sf.metadata.previewSupported', supported);
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updateContext));
  updateContext(vscode.window.activeTextEditor);

  // File-watcher: any change/create marks every preview org dirty so the
  // next preview re-deploys; any delete clears all preview orgs. Watch every
  // package directory declared in sfdx-project.json (not just the conventional
  // force-app/main/default), so a multi-package or non-force-app project is covered.
  // The package-directory list is read once here at activation; editing
  // sfdx-project.json to add or remove a package directory takes effect only after
  // the next window reload. A directory added after activation has no watcher, so
  // edits under it never markDirty(); since the deploy is gated on that dirty flag it
  // is NOT re-deployed until reload (getSourcePaths would include it, but nothing
  // triggers a fresh deploy).
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder) {
    // A present-but-unparseable sfdx-project.json (e.g. a typo mid-edit) silently
    // falls back to watching force-app/main/default, which may not be the user's
    // real source — so the appendLine below lands on a channel they never opened.
    // Escalate ONLY that case to a visible toast so the user learns why Preview
    // stopped tracking their edits; a genuinely missing file stays quiet (it's the
    // expected single-package fallback).
    const onUnparseableConfig = (reason: string): void => {
      void vscode.window.showWarningMessage(
        `Metadata Preview could not read or parse sfdx-project.json (${reason}); watching the default source folder until it is fixed. See the Metadata Preview output for details.`
      );
    };
    for (const dir of getPackageDirectories(
      folder.uri.fsPath,
      msg => outputChannel?.appendLine(msg),
      onUnparseableConfig
    )) {
      // A package dir at the project root normalizes to '.', whose glob './**/*'
      // matches nothing in VS Code's matcher; use '**/*' so watching still works.
      const glob = dir === '.' ? '**/*' : `${dir}/**/*`;
      const pattern = new vscode.RelativePattern(folder, glob);
      void seedPlanMatcher.prime();
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      watcher.onDidChange(uri => {
        if (isSeedPlan(uri?.fsPath)) return;
        void engine.markDirty();
      });
      watcher.onDidCreate(uri => {
        if (isSeedPlan(uri?.fsPath)) return;
        void engine.markDirty();
      });
      watcher.onDidDelete(uri => {
        if (isSeedPlan(uri?.fsPath)) return;
        void (async () => {
          try {
            // A delete tears down the reusable preview org(s); record it only
            // when one was actually invalidated, so the next preview's fresh
            // rebuild can be attributed to a delete rather than looking random.
            // `sourceOrgId` (present whenever count > 0) attributes the teardown.
            const { count, sourceOrgId } = await engine.deleteAll();
            if (count > 0) {
              telemetry?.sendEvent(TelemetryEvent.OrgInvalidated, sourceOrgId ? { sourceOrgId } : undefined, {
                orgCount: count
              });
            }
          } catch (error) {
            outputChannel?.appendLine(
              `deleteAll failed after a file delete: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        })();
      });
      context.subscriptions.push(watcher);
    }
  }
}

export function deactivate(): void {
  // Release telemetry (Core owns its lifecycle; this is a no-op today) and reset
  // the Core broker so a re-activation re-initializes cleanly.
  void telemetry?.dispose();
  telemetry = undefined;
  CoreExtensionService.reset();
  // Disposing the output channel is all that's needed — the engine holds no
  // global state of its own.
  outputChannel?.dispose();
  outputChannel = undefined;
}
