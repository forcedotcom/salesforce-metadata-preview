import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { Org } from '@salesforce/core';
import { PreviewEngine, type PreviewContext, type PreviewResult } from '@salesforce/metadata-preview-core';
import { VSCodePreviewStorage } from './adapters/vscodePreviewStorage';
import { VSCodeProjectFiles, getPackageDirectories } from './adapters/vscodeProjectFiles';
import { VSCodeLogger } from './adapters/vscodeLogger';
import { VSCodeUIService } from './adapters/vscodeUIService';
import { PreviewLoadingPanel } from './webview/previewLoadingPanel';
import { mapErrorView } from './webview/previewErrorView';
import { CONFIG_SECTION, FIX_WITH_VIBES_SETTING } from './constants/constants';

let outputChannel: vscode.OutputChannel | undefined;
let isExecuting = false;

/**
 * Whether the "Fix with Vibes" affordance is enabled, read from the
 * `salesforce.metadataPreview.enableFixWithVibes` setting (default `false`).
 * Read per-failure rather than cached at activation so toggling the setting
 * takes effect on the next preview without a window reload.
 */
const isFixWithVibesEnabled = (): boolean =>
  vscode.workspace.getConfiguration(CONFIG_SECTION).get<boolean>(FIX_WITH_VIBES_SETTING, false);

/**
 * Build the {@link PreviewContext} the engine needs at activation time.
 * VS Code: source connection comes from the user's currently authenticated
 * default org. App Studio's adapter would build this from request-scoped
 * alias resolution — same shape, different lookup path.
 */
const buildVSCodeContext = (channel: vscode.OutputChannel, ui: VSCodeUIService): PreviewContext => {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const projectId = workspaceRoot ? createHash('sha256').update(workspaceRoot).digest('hex') : undefined;

  const logger = new VSCodeLogger(channel);
  return {
    storage: new VSCodePreviewStorage(),
    projectFiles: new VSCodeProjectFiles(logger),
    getSourceConnection: async () => (await Org.create()).getConnection(),
    ui,
    logger,
    projectId
  };
};

/**
 * Resolve the path of the file the user is acting on: the URI from the
 * command invocation if present, otherwise the active text editor's file.
 */
const getActiveFilePath = (uri?: vscode.Uri): string | undefined =>
  uri?.fsPath ?? vscode.window.activeTextEditor?.document.uri.fsPath;

/** Agentforce Vibes caps the composer payload; truncate host-side to fit. */
const AFV_COMPOSER_MAX_CHARS = 100000;

/**
 * Hand a deploy error to Agentforce Vibes' chat composer. AFV reveals its
 * sidebar and pre-fills the composer; the user presses Send. The command is
 * only present once AFV is installed AND past its own setup — proving "ready"
 * up front is not possible (`getExtension` only proves installed), so the
 * try/catch is the authoritative readiness check: a missing / not-yet-ready AFV
 * degrades gracefully to an info toast rather than a thrown preview error.
 */
async function fixWithVibes(errorText: string): Promise<void> {
  const truncated =
    errorText.length > AFV_COMPOSER_MAX_CHARS
      ? errorText.slice(0, AFV_COMPOSER_MAX_CHARS) + '\n\n[Truncated]'
      : errorText;
  try {
    await vscode.commands.executeCommand('agentforce.populateComposer', { text: truncated });
  } catch (error) {
    // A missing / not-yet-ready AFV is the likely cause (the command isn't
    // registered), but the command could also throw internally with AFV
    // installed and ready. Log the real error so that case is diagnosable
    // (rather than swallowed) before showing the most-likely-cause toast.
    outputChannel?.appendLine(
      `Fix with Vibes failed to invoke agentforce.populateComposer: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
    );
    void vscode.window.showInformationMessage(
      'Agentforce Vibes is not available. Install and set it up to use "Fix with Vibes".'
    );
  }
}

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('Metadata Preview');

  const uiService = new VSCodeUIService();
  const engine = new PreviewEngine(buildVSCodeContext(outputChannel, uiService));

  // The single owning reference to the currently-live preview panel, kept across
  // command invocations (per the error-state lifecycle plan). It survives the
  // failed path — where the panel is intentionally NOT disposed so the user can
  // retry — so a fresh invocation (or a retry-to-success) can still dispose it.
  // Kept in sync with `uiService.setPanel` (which the core uses for `reportStage`).
  let currentPanel: PreviewLoadingPanel | undefined;

  // Tear down the live panel and clear both owning references. Idempotent and a
  // no-op when nothing is live — safe to call from the command top, the terminal
  // ok/no-plugin branches, and the defensive `finally`.
  const closePanel = (): void => {
    currentPanel?.dispose();
    currentPanel = undefined;
    uiService.setPanel(undefined);
  };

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
      async (uri?: vscode.Uri): Promise<PreviewResult | undefined> => {
        if (isExecuting) {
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
          const filePath = getActiveFilePath(uri);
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
              retained = true;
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
              await vscode.commands.executeCommand('simpleBrowser.show', result.frontdoorUrl);
              return;
            }
            if (result.status === 'failed') {
              retained = true;
              // "Fix with Vibes" is gated by a VS Code setting (default off). When
              // enabled, the button renders only for a fixable deploy failure
              // (mapErrorView keys `showFixWithVibes` off `fixable` AND the flag),
              // so the wired callback is unreachable for non-deploy failures; when
              // disabled, the callback is omitted entirely and the button never
              // shows. Read per-failure so a settings toggle applies next preview.
              const fixEnabled = isFixWithVibesEnabled();
              panel.showError(
                mapErrorView(result, fixEnabled),
                onRetry,
                fixEnabled ? text => void fixWithVibes(text) : undefined
              );
              return;
            }
            // 'no-plugin' falls through: the engine already toasted; dispose.
            closePanel();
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
            void (async () => {
              try {
                const retryResult = await engine.preview({ filePath });
                await handleResult(retryResult);
              } catch (error) {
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

          const result = await engine.preview({ filePath });
          await handleResult(result);
          // Hand the first PreviewResult back to a programmatic caller (e.g. an
          // executeCommand<PreviewResult> consumer) alongside the UI side effects.
          // The returned promise carries the FIRST result only; a later onRetry
          // result runs after this await settles and is out of the return channel.
          // When filePath is undefined, `result` is the home-page preview, never
          // undefined.
          return result;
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
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      watcher.onDidChange(() => {
        void engine.markDirty();
      });
      watcher.onDidCreate(() => {
        void engine.markDirty();
      });
      watcher.onDidDelete(() => {
        void engine.deleteAll();
      });
      context.subscriptions.push(watcher);
    }
  }
}

export function deactivate(): void {
  // Disposing the output channel is all that's needed — the engine holds no
  // global state of its own.
  outputChannel?.dispose();
  outputChannel = undefined;
}
