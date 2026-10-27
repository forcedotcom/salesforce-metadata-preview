import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ErrorView } from './previewErrorView';

/** The last stage reported, replayed when the theme changes and the HTML re-renders. */
interface StageState {
  index: number;
  total: number;
  label: string;
}

/** Which layout the panel is currently rendering. */
type PanelMode = 'loading' | 'error';

/**
 * Controller for the "Preview" webview. Renders one of two layouts, switched by
 * an internal `mode`:
 *  - `loading` (default): a dynamic stage message ("{label} (N/M)") + a
 *    horizontal dot bar that advances as the pipeline reports stages; disposed
 *    on success (hand-off to Simple Browser).
 *  - `error` (via {@link showError}): the same panel swaps IN PLACE to an error
 *    state — brand SVG, a friendly title mapped from the failure code, the
 *    verbatim server `reason`, a retryable-only "Try Again", and a collapsible
 *    stack trace when `detail` exists. "Try Again" posts `{type:'retry'}` to a
 *    host callback; the panel owns no pipeline knowledge and is deliberately NOT
 *    disposed on failure (the host keeps it open for retry).
 *
 * Three invariants make this correct, each documented at its site:
 *  - XSS: server strings reach the DOM only via `textContent` — {@link getErrorHTML}.
 *  - CSP + theming: strict `default-src 'none'` + per-load nonce, inline SVG,
 *    `var(--vscode-*)` colors — {@link getLoadingHTML}.
 *  - Stage-delivery race: stages buffered until the webview's `ready` handshake,
 *    then flushed in order — {@link pendingStages} / {@link onWebviewReady}.
 *
 * (Delivery guarantees every stage is DELIVERED, not that each stays on screen
 * long enough to perceive — a per-stage dwell is a separate product decision.)
 */
export class PreviewLoadingPanel {
  private readonly panel: vscode.WebviewPanel;
  /** Cached loading-illustration SVG markup — read once, reused across re-renders. */
  private readonly svgMarkup: string;
  /** Cached error-illustration ("unplugged") SVG markup — read once, reused. */
  private readonly errorSvgMarkup: string;
  /** Which layout the panel renders. Starts on `loading`; {@link showError} flips it. */
  private mode: PanelMode = 'loading';
  /** The error view currently displayed; re-posted on the `ready` handshake in error mode. */
  private errorView?: ErrorView;
  /** Host callback invoked when the webview posts `{type:'retry'}` (only in error mode). */
  private onRetry?: () => void;
  /**
   * Host callback invoked when the webview posts `{type:'fix-with-vibes'}` (only
   * in error mode, only for a `fixable` deploy failure, and only while the button
   * is idle). The click carries no text: the panel owns no AFV knowledge and the
   * host builds the request from the failed result it already holds.
   */
  private onFixWithVibes?: () => void;
  /**
   * Stages reported while the webview wasn't ready, kept in arrival order so the
   * `ready` handshake can flush all of them. A single slot would coalesce
   * rapid-fire stages (warm reuse) down to the last, dropping earlier ones.
   */
  private pendingStages: StageState[] = [];
  /** The last stage posted to the webview; replayed on a theme re-render. */
  private currentStage?: StageState;
  /** True once the webview's listener has announced itself via `{type:'ready'}`. */
  private webviewReady = false;
  /**
   * True once the panel is torn down (by {@link dispose} OR by the user closing
   * the editor tab). Guards every webview touch — a `postMessage`/`html` set on a
   * disposed webview throws in real VS Code — so a late stage/error post after the
   * user closed the panel is a safe no-op, not a silent rejection.
   */
  private disposed = false;
  /** Host callback fired ONLY on user-initiated disposal (tab close), not on {@link dispose}. */
  private onDisposed?: () => void;
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(panel: vscode.WebviewPanel, svgMarkup: string, errorSvgMarkup: string) {
    this.panel = panel;
    this.svgMarkup = svgMarkup;
    this.errorSvgMarkup = errorSvgMarkup;

    // Single inbound-message handler, whitelist-validated so an unexpected
    // message can never drive host behavior:
    //  - `ready`: the readiness handshake — flush buffered stages (loading), or
    //    (re)post the current error payload (error), so state survives a re-render.
    //  - `retry`: invoke the host-supplied callback, but ONLY in error mode and
    //    only when a callback is registered.
    //  - `fix-with-vibes`: tell the host the user asked for a fix, ONLY in error
    //    mode, only when a callback is registered, and only while the button is
    //    idle (a double click cannot start a second hand-off).
    // Any other `type` is ignored.
    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((msg: { type?: string }) => {
        if (msg?.type === 'ready') {
          this.onWebviewReady();
        } else if (msg?.type === 'retry' && this.mode === 'error' && this.onRetry) {
          this.onRetry();
        } else if (
          msg?.type === 'fix-with-vibes' &&
          this.mode === 'error' &&
          this.onFixWithVibes &&
          (this.errorView?.fixState ?? 'idle') === 'idle'
        ) {
          this.onFixWithVibes();
        }
      })
    );

    this.render();

    // Re-render with a fresh nonce on theme change. The reloaded script
    // re-announces `ready`, which replays the current stage — so the stepper
    // state survives the swap without a manual re-post here.
    this.disposables.push(
      vscode.window.onDidChangeActiveColorTheme(() => {
        this.render();
      })
    );

    // The user can close the "Preview" tab at any time — including on the failed
    // path, where the panel is intentionally left open for retry. Without this,
    // the theme subscription would leak and a subsequent theme switch (or a late
    // stage/error post) would touch a disposed webview and throw. Mark disposed
    // (so every webview touch no-ops), release our own subscriptions, and notify
    // the host so it clears its owning references — treating the close as an
    // abort. Not re-entrant with `dispose()`: the flag guards a double teardown.
    this.disposables.push(
      this.panel.onDidDispose(() => {
        if (this.disposed) {
          return;
        }
        this.disposed = true;
        this.disposables.forEach(d => d.dispose());
        this.disposables.length = 0;
        this.onDisposed?.();
      })
    );
  }

  /**
   * Register a callback fired when the user closes the panel's editor tab (NOT
   * when the host calls {@link dispose}). The host uses this to clear its owning
   * `currentPanel` reference and treat the close as an abort of the in-flight
   * preview, so a later stage/error post is never routed at a dead panel.
   */
  onDidUserClose(callback: () => void): void {
    this.onDisposed = callback;
  }

  /**
   * Create the panel. Reads and caches both brand SVGs from `media/` under the
   * extension install path (`preview-loading.svg` for the loading layout,
   * `preview-error.svg` for the error layout) — read once here, reused across
   * theme re-renders and a loading→error swap.
   */
  static create(context: vscode.ExtensionContext): PreviewLoadingPanel {
    const panel = vscode.window.createWebviewPanel('sf.metadata.preview.loading', 'Preview', vscode.ViewColumn.One, {
      enableScripts: true,
      localResourceRoots: []
    });
    // Brand the editor tab with the built-in `play` codicon (the same glyph the
    // "Preview" action button uses) instead of the generic webview icon. A
    // ThemeIcon follows the user's theme, so it needs no shipped asset.
    panel.iconPath = new vscode.ThemeIcon('play');
    const svgMarkup = readFileSync(join(context.extensionPath, 'media', 'preview-loading.svg'), 'utf8');
    const errorSvgMarkup = readFileSync(join(context.extensionPath, 'media', 'preview-error.svg'), 'utf8');
    return new PreviewLoadingPanel(panel, svgMarkup, errorSvgMarkup);
  }

  /** Advance the stepper to `Stage {index} of {total}` with the given label. */
  updateStage(index: number, total: number, label: string): void {
    const stage: StageState = { index, total, label };
    // Post now if the webview listener is live; otherwise buffer in order so the
    // `ready` handshake flushes every queued stage (never just the latest).
    if (this.webviewReady) {
      this.postStage(stage);
    } else {
      this.pendingStages.push(stage);
    }
  }

  /**
   * Swap the panel IN PLACE to the error layout: store the view + retry callback,
   * flip `mode`, and re-render (fresh nonce + readiness reset, exactly like a
   * theme re-render). The reloaded error script re-announces `ready`, and the
   * host re-posts the error payload — the same handshake the stepper uses — so
   * the message/detail/retry state survives the swap. The panel is intentionally
   * NOT disposed here (the host keeps it open for retry).
   *
   * `onFixWithVibes` is optional (only wired for a `fixable` deploy failure) and
   * fires when the user clicks "Fix with Vibes".
   */
  showError(view: ErrorView, onRetry: () => void, onFixWithVibes?: () => void): void {
    this.mode = 'error';
    this.errorView = view;
    this.onRetry = onRetry;
    this.onFixWithVibes = onFixWithVibes;
    this.render();
  }

  /**
   * Change part of the error view in place (the Fix with Vibes button state and
   * the status line) without reloading the document. A no-op unless
   * the panel is currently showing an error, so a late update that lands after the
   * panel went back to loading, or was closed, cannot resurrect a stale error.
   */
  updateErrorView(patch: Partial<ErrorView>): void {
    if (this.mode !== 'error' || !this.errorView) {
      return;
    }
    this.errorView = { ...this.errorView, ...patch };
    // Before the `ready` handshake the merged view is posted by it; after, post now.
    if (this.webviewReady) {
      this.postError();
    }
  }

  /**
   * Swap the panel back to the loading layout for a retry. Clears the error view
   * and its callbacks plus any stage carried over from the failed run, flips
   * `mode` back to `loading`, and re-renders (fresh nonce + readiness reset,
   * exactly like {@link showError}). The reloaded loading script re-announces
   * `ready`; the re-run pipeline's {@link updateStage} calls then drive the
   * stepper. The host calls this from its retry handler BEFORE re-running the
   * preview so the user sees the stepper again immediately instead of the error
   * screen sitting frozen while the retry runs (the error document's listener
   * ignores stage posts, so without this swap the retry is invisible on screen).
   */
  showLoading(): void {
    this.mode = 'loading';
    this.errorView = undefined;
    this.onRetry = undefined;
    this.onFixWithVibes = undefined;
    // Drop the failed run's last stage so the `ready` handshake can't replay a
    // stale "Stage N of M" before the re-run reports its own first stage.
    this.currentStage = undefined;
    this.pendingStages = [];
    this.render();
  }

  /**
   * Mark the webview ready. In loading mode, flush any stages buffered before the
   * listener was live (in arrival order), else replay the current stage so a
   * theme re-render mid-pipeline isn't blank. In error mode, (re)post the current
   * error payload — mirroring the `currentStage` replay — so a re-render keeps
   * the error visible.
   */
  private onWebviewReady(): void {
    this.webviewReady = true;
    if (this.mode === 'error') {
      this.postError();
      return;
    }
    if (this.pendingStages.length > 0) {
      const queued = this.pendingStages;
      this.pendingStages = [];
      queued.forEach(stage => this.postStage(stage));
    } else if (this.currentStage) {
      this.postStage(this.currentStage);
    }
  }

  /**
   * Dispose the panel and its subscriptions. Idempotent: guarded by `disposed`
   * so a host double-dispose (or a dispose after the user already closed the tab,
   * which fired `onDidDispose`) is a no-op. Does NOT invoke `onDidUserClose` —
   * that callback fires only for a user-initiated close, so a host-driven dispose
   * can't recursively clear the very reference it's already tearing down.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposables.forEach(d => d.dispose());
    this.disposables.length = 0;
    this.panel.dispose();
  }

  private postStage(stage: StageState): void {
    this.currentStage = stage;
    // A stage can arrive after the user closed the panel (the pipeline keeps
    // running); skip the post rather than throw on a disposed webview.
    if (this.disposed) {
      return;
    }
    void this.panel.webview.postMessage({ type: 'stage', index: stage.index, total: stage.total, label: stage.label });
  }

  /**
   * Post the current error view to the webview. The `message` and `detail` are
   * server-influenced strings; the inline script sets them via `textContent`
   * only (see {@link getErrorHTML}), so posting them as data is safe. `showRetry`
   * gates the button and `detail` presence gates the collapsible section — the
   * DOM shape is fixed in the HTML, the script only toggles visibility + text.
   */
  private postError(): void {
    // No view yet, or the user closed the panel before the failure surfaced —
    // either way, don't post at a disposed webview.
    if (!this.errorView || this.disposed) {
      return;
    }
    void this.panel.webview.postMessage({
      type: 'error',
      title: this.errorView.title,
      message: this.errorView.message,
      showRetry: this.errorView.showRetry,
      detail: this.errorView.detail,
      showFixWithVibes: this.errorView.showFixWithVibes,
      fixState: this.errorView.fixState,
      notice: this.errorView.notice
    });
  }

  private render(): void {
    // A theme change can fire after the user closed the panel; setting `.html`
    // on a disposed webview throws, so skip the re-render.
    if (this.disposed) {
      return;
    }
    // A new HTML document means a new listener that hasn't registered yet, so
    // readiness resets until the reloaded script re-announces `ready`.
    this.webviewReady = false;
    const nonce = randomBytes(16).toString('base64');
    this.panel.webview.html = this.getHTML(nonce);
  }

  /** Build the document for the current `mode`. */
  getHTML(nonce: string): string {
    return this.mode === 'error' ? this.getErrorHTML(nonce) : this.getLoadingHTML(nonce);
  }

  /**
   * Build the loading document. The CSP locks everything to the per-load `nonce`;
   * the SVG is inlined directly so it needs no `img-src`. Colors around the
   * illustration come from `var(--vscode-*)` so it tracks Light/Dark/High-Contrast.
   */
  private getLoadingHTML(nonce: string): string {
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"
    />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Preview</title>
    <style nonce="${nonce}">
      body {
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 100vh;
        color: var(--vscode-foreground);
        background-color: var(--vscode-editor-background);
        font-family: var(--vscode-font-family);
      }
      .illustration {
        margin-bottom: 24px;
      }
      .title {
        font-size: 1.6rem;
        font-weight: 700;
        margin: 0 0 8px;
        text-align: center;
      }
      .stage-label {
        color: var(--vscode-descriptionForeground);
        margin-bottom: 24px;
        text-align: center;
      }
      /* Horizontal dot-progress bar: one dot per stage joined by a connector
         line. Completed + active steps render as a hollow ring (blue outer,
         background-colored inner, per the Figma); pending steps stay small
         muted solid dots. */
      .stepper {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        align-items: center;
        gap: 0;
      }
      .stepper li {
        display: flex;
        align-items: center;
      }
      .dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        /* border-box so the ring's border stays inside the declared width
           rather than inflating the dot. */
        box-sizing: border-box;
        background-color: var(--vscode-descriptionForeground);
        opacity: 0.4;
        flex: 0 0 auto;
        transition: all 0.2s ease;
      }
      /* Ring: a background-colored center inside a blue outer border. Tracks the
         theme — the "white" center is the editor background, so it reads as a
         hollow ring in light and dark alike. */
      .stepper li.done .dot,
      .stepper li.active .dot {
        width: 14px;
        height: 14px;
        background-color: var(--vscode-editor-background);
        border: 3px solid var(--vscode-button-background);
        opacity: 1;
      }
      /* Connector segment trailing each dot except the last. Filled up to and
         including the active dot to read as "progress so far". */
      .connector {
        width: 48px;
        height: 2px;
        background-color: var(--vscode-descriptionForeground);
        opacity: 0.4;
        flex: 0 0 auto;
      }
      .stepper li.done .connector {
        background-color: var(--vscode-button-background);
        opacity: 1;
      }
      /* Ambient "still working" ring: a continuous spin reassures the user the
         preview is live between the stepper's discrete stage transitions, filling
         the gap left by the native progress spinner the host suppresses. Pure CSS
         (no shipped asset) so the strict CSP needs no img-src, and it reuses the
         stepper rings' button token to track the theme. */
      .spinner {
        width: 50px;
        height: 50px;
        margin-top: 32px;
        box-sizing: border-box;
        border: 4px solid var(--vscode-button-background);
        border-top-color: transparent;
        border-radius: 50%;
        animation: spin 1s linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      /* Respect reduced-motion: drop the spin and complete the ring so it reads
         as a calm static indicator rather than a frozen arc. */
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation: none;
          border-top-color: var(--vscode-button-background);
        }
      }
    </style>
  </head>
  <body>
    <div class="illustration">${this.svgMarkup}</div>
    <h1 class="title">Your preview org is on its way</h1>
    <!-- role="status" (aria-live="polite") makes each stage change announce to a
         screen reader as its textContent is updated — this is the panel's live
         progress surface for assistive tech. -->
    <div class="stage-label" id="stage-label" role="status" aria-live="polite">Preparing your preview...</div>
    <ol class="stepper" id="stepper"></ol>
    <!-- Decorative: #stage-label (a live region above) already announces progress
         to a screen reader, so the spinner is aria-hidden to avoid a redundant
         "Loading" announcement. -->
    <div class="spinner" aria-hidden="true"></div>
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const labelEl = document.getElementById('stage-label');
      const stepperEl = document.getElementById('stepper');

      window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || msg.type !== 'stage') {
          return;
        }
        // Message line: the bare pipeline label plus a "(N/M)" count. The label
        // is set via textContent (inert text) — never innerHTML — so a hostile
        // label can never execute. The count is composed from numeric fields.
        labelEl.textContent = msg.label + ' (' + msg.index + '/' + msg.total + ')';

        // Horizontal dot bar: one dot per stage, each followed by a connector
        // (except the last). Dots/connectors up to the active index read as done.
        stepperEl.innerHTML = '';
        for (let i = 1; i <= msg.total; i++) {
          const li = document.createElement('li');
          if (i < msg.index) {
            li.className = 'done';
          } else if (i === msg.index) {
            li.className = 'active';
          }
          const dot = document.createElement('span');
          dot.className = 'dot';
          li.appendChild(dot);
          if (i < msg.total) {
            const connector = document.createElement('span');
            connector.className = 'connector';
            li.appendChild(connector);
          }
          stepperEl.appendChild(li);
        }
      });

      // Announce that the listener above is live so the host flushes the latest
      // stage. This closes the race where a stage reported before this script
      // ran (warm-org reuse) would otherwise be dropped.
      vscode.postMessage({ type: 'ready' });
    </script>
  </body>
</html>`;
  }

  /**
   * Build the error document (same CSP / nonce / inline-SVG contract as
   * {@link getLoadingHTML}).
   *
   * XSS invariant: the server-influenced strings (`message`, `detail`) — and the
   * `title` — are NOT interpolated into this HTML. The DOM shape is fixed here;
   * the inline script sets every text via `textContent` from the posted `error`
   * payload and toggles the Retry button / collapsible section via `classList`
   * only. No server value ever reaches an `innerHTML` sink, and the Retry /
   * collapse controls are wired with `addEventListener`, never inline `on*`.
   *
   * Theme deviation (deliberate): the Figma crimson title maps to
   * `var(--vscode-errorForeground)` (not a hard-coded hex) so it reads in
   * Light/Dark/High-Contrast.
   */
  private getErrorHTML(nonce: string): string {
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"
    />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Preview</title>
    <style nonce="${nonce}">
      body {
        margin: 0;
        padding: 0 24px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 100vh;
        color: var(--vscode-foreground);
        background-color: var(--vscode-editor-background);
        font-family: var(--vscode-font-family);
      }
      .illustration {
        margin-bottom: 24px;
      }
      /* Figma crimson mapped to the theme token so it reads in every theme. */
      .title {
        font-size: 1.6rem;
        font-weight: 700;
        margin: 0 0 8px;
        text-align: center;
        color: var(--vscode-errorForeground);
      }
      .message {
        color: var(--vscode-descriptionForeground);
        margin: 0 0 24px;
        text-align: center;
        max-width: 560px;
        /* Preserve server line breaks without allowing markup — this element is
           only ever written via textContent. */
        white-space: pre-wrap;
        word-break: break-word;
      }
      .retry {
        font-family: inherit;
        font-size: 0.9rem;
        padding: 6px 14px;
        border: none;
        border-radius: 2px;
        cursor: pointer;
        color: var(--vscode-button-foreground);
        background-color: var(--vscode-button-background);
      }
      .retry:hover {
        background-color: var(--vscode-button-hoverBackground);
      }
      /* "Fix with Vibes" is a distinct, agentic affordance: a fixed AI-brand
         gradient (theme-independent by design, like the crimson title) with a
         sparkle glyph, a soft glow, and a shimmer that sweeps on hover so the
         button reads as "hand this to an agent" rather than a plain action. */
      .fix-vibes {
        font-family: inherit;
        font-size: 0.9rem;
        font-weight: 600;
        margin-top: 10px;
        padding: 8px 18px;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        color: #ffffff;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background-image: linear-gradient(100deg, #8a5cf6 0%, #4b6ef5 45%, #12b5c9 100%);
        background-size: 200% auto;
        background-position: left center;
        box-shadow: 0 1px 8px rgba(110, 90, 240, 0.35);
        transition:
          background-position 0.5s ease,
          box-shadow 0.2s ease,
          transform 0.08s ease;
      }
      .fix-vibes:hover {
        background-position: right center;
        box-shadow: 0 3px 16px rgba(110, 90, 240, 0.55);
      }
      .fix-vibes:active {
        transform: translateY(1px);
      }
      .fix-vibes .sparkle {
        width: 15px;
        height: 15px;
        flex: none;
        /* A gentle twinkle keeps the affordance feeling "alive" / AI-driven. */
        animation: sparkle-twinkle 2.4s ease-in-out infinite;
      }
      @keyframes sparkle-twinkle {
        0%,
        100% {
          opacity: 1;
          transform: scale(1);
        }
        50% {
          opacity: 0.6;
          transform: scale(0.82);
        }
      }
      /* Respect reduced-motion: drop the shimmer sweep and the twinkle. */
      @media (prefers-reduced-motion: reduce) {
        .fix-vibes {
          transition: box-shadow 0.2s ease;
        }
        .fix-vibes .sparkle {
          animation: none;
        }
      }
      /* The gradient has no border for the default outline to sit on, so draw the
         focus ring explicitly, in the theme's focus color. */
      .fix-vibes:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 2px;
      }
      /* aria-disabled, not disabled: a disabled button drops focus and leaves the tab
         order, so a keyboard or screen reader user who just clicked would be thrown
         back to the top of the page and could not reach the notice that says why.
         The hover and press effects are cancelled so it does not look clickable. */
      .fix-vibes[aria-disabled='true'],
      .fix-vibes[aria-disabled='true']:hover,
      .fix-vibes[aria-disabled='true']:active {
        cursor: default;
        opacity: 0.7;
        background-position: left center;
        box-shadow: none;
        transform: none;
      }
      /* One-line status under the buttons (hand-off progress, why it stopped). */
      .notice {
        margin: 14px 0 0;
        max-width: 560px;
        text-align: center;
        color: var(--vscode-descriptionForeground);
        word-break: break-word;
      }
      .notice:empty {
        margin: 0;
      }
      .stacktrace {
        margin-top: 20px;
        width: 100%;
        max-width: 560px;
      }
      .stacktrace summary {
        cursor: pointer;
        color: var(--vscode-descriptionForeground);
      }
      .stacktrace pre {
        white-space: pre-wrap;
        word-break: break-word;
        margin: 8px 0 0;
        padding: 8px;
        border-radius: 2px;
        background-color: var(--vscode-textCodeBlock-background);
        color: var(--vscode-foreground);
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 0.85rem;
        /* Cap the height so a long deploy component-failure summary scrolls
           inside the box instead of pushing the page down indefinitely. */
        max-height: 240px;
        overflow-y: auto;
      }
      /* Class toggle (not a server string in an HTML sink) hides the Retry
         button and the stack-trace section until the payload enables them. */
      .hidden {
        display: none;
      }
    </style>
  </head>
  <body>
    <div class="illustration">${this.errorSvgMarkup}</div>
    <h1 class="title" id="error-title"></h1>
    <p class="message" id="error-message"></p>
    <button class="retry hidden" id="error-retry" type="button">Try Again</button>
    <button class="fix-vibes hidden" id="error-fix-vibes" type="button" aria-describedby="error-notice">
      <svg class="sparkle" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
        <path d="M12 0l2.4 6.9L21 9.3l-6.6 2.4L12 18l-2.4-6.3L3 9.3l6.6-2.4z" />
        <path d="M19 14l1 2.8L23 18l-2.8 1L19 22l-1.2-3L15 18l2.8-1.2z" opacity="0.75" />
      </svg>
      <span id="error-fix-vibes-label">Fix with Vibes</span>
    </button>
    <!-- role="status" (aria-live="polite") announces hand-off progress to a screen
         reader as its textContent changes. It is never display:none, only empty: a
         live region that appears together with its text is often not announced. -->
    <p class="notice" id="error-notice" role="status" aria-live="polite"></p>
    <details class="stacktrace hidden" id="error-stacktrace">
      <summary>Stack Trace</summary>
      <pre id="error-detail"></pre>
    </details>
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const titleEl = document.getElementById('error-title');
      const messageEl = document.getElementById('error-message');
      const retryEl = document.getElementById('error-retry');
      const fixVibesEl = document.getElementById('error-fix-vibes');
      const fixVibesLabelEl = document.getElementById('error-fix-vibes-label');
      const noticeEl = document.getElementById('error-notice');
      const stacktraceEl = document.getElementById('error-stacktrace');
      const detailEl = document.getElementById('error-detail');

      // Retry is wired via addEventListener (never an inline on* attribute); the
      // host owns the actual re-run behind the {type:'retry'} message.
      retryEl.addEventListener('click', () => {
        vscode.postMessage({ type: 'retry' });
      });

      // "Fix with Vibes" only signals intent: the host already holds the failed
      // result and builds the request itself, so no error text round-trips through
      // the webview. The button disables at once so a double click cannot send
      // twice; the host's next payload sets the real state. It is disabled with
      // aria-disabled (it keeps focus; see the CSS), so the click handler is what
      // enforces it. Wired via addEventListener, never an inline on* attribute.
      const isFixDisabled = () => fixVibesEl.getAttribute('aria-disabled') === 'true';
      const setFixDisabled = disabled => fixVibesEl.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      fixVibesEl.addEventListener('click', () => {
        if (isFixDisabled()) {
          return;
        }
        setFixDisabled(true);
        vscode.postMessage({ type: 'fix-with-vibes' });
      });

      window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || msg.type !== 'error') {
          return;
        }
        // Every server-influenced string is written via textContent (inert text)
        // — never innerHTML — so a hostile message/detail can never execute.
        titleEl.textContent = msg.title;
        messageEl.textContent = msg.message;

        // Retry button: shown only when the failure is retryable. classList
        // toggle carries no server string into an HTML sink.
        if (msg.showRetry) {
          retryEl.classList.remove('hidden');
        } else {
          retryEl.classList.add('hidden');
        }

        // Collapsible stack-trace: shown only when diagnostic detail exists. The
        // detail text lands in a <pre> via textContent, inside a native <details>.
        if (msg.detail) {
          detailEl.textContent = msg.detail;
          stacktraceEl.classList.remove('hidden');
        } else {
          detailEl.textContent = '';
          stacktraceEl.classList.add('hidden');
        }

        // "Fix with Vibes" button: shown ONLY when showFixWithVibes is true (a
        // fixable deploy failure). Non-deploy failures carry detail too, so this
        // is gated on the flag, never on detail presence. classList toggle
        // carries no server string into an HTML sink.
        if (msg.showFixWithVibes) {
          fixVibesEl.classList.remove('hidden');
        } else {
          fixVibesEl.classList.add('hidden');
        }

        // Button state: idle is clickable; sending, handedOff and unavailable are
        // not. The labels are fixed strings chosen here, never a host-supplied
        // value. Unavailable keeps the plain label; the notice says why.
        if (msg.fixState === 'unavailable') {
          setFixDisabled(true);
          fixVibesLabelEl.textContent = 'Fix with Vibes';
        } else if (msg.fixState === 'sending') {
          setFixDisabled(true);
          fixVibesLabelEl.textContent = 'Sending to Agentforce Vibes...';
        } else if (msg.fixState === 'handedOff') {
          setFixDisabled(true);
          fixVibesLabelEl.textContent = 'Sent to Agentforce Vibes';
        } else {
          setFixDisabled(false);
          fixVibesLabelEl.textContent = 'Fix with Vibes';
        }

        // Status line: inert text. It stays rendered (see the markup) and collapses when empty.
        noticeEl.textContent = msg.notice || '';
      });

      // Announce the listener is live so the host (re)posts the error payload —
      // the same handshake the stepper uses, so the error survives a re-render.
      vscode.postMessage({ type: 'ready' });
    </script>
  </body>
</html>`;
  }
}
