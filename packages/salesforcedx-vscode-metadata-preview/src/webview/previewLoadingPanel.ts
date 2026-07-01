import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The last stage reported, replayed when the theme changes and the HTML re-renders. */
interface StageState {
  index: number;
  total: number;
  label: string;
}

/**
 * Controller for the "Preview" loading webview. Opens immediately on
 * preview, renders a static title with a dynamic stage message ("{label} (N/M)")
 * and a horizontal dot-progress bar that advances as the core pipeline reports
 * stages, and disposes on success (hand-off to Simple Browser) or failure.
 *
 * Security/theming invariants:
 *  - Strict CSP: `default-src 'none'` with a per-load `crypto.randomBytes` nonce
 *    gating `<style>`/`<script>`. The brand SVG is inlined into the document so
 *    no `img-src` relaxation is needed (it is self-contained — inline gradient
 *    and filter `<defs>`, no external refs).
 *  - Theme-agnostic: every color around the illustration uses `var(--vscode-*)`;
 *    the only hard-coded colors are the SVG's own brand gradient. On a theme
 *    change the HTML is regenerated with a fresh nonce (the current stage then
 *    replays via the readiness handshake described below).
 *
 * Delivery (no dropped stage): a webview can only receive `postMessage` once
 * its inline `<script>` has run and registered the `message` listener. On the
 * warm-org reuse path several stages are reported within milliseconds of
 * creating the panel — before that listener exists — so a naive post is lost.
 * To close this race the webview posts a `{type:'ready'}` handshake the moment
 * its listener is live; the host buffers EVERY stage reported before then (in
 * order) and flushes them all on `ready`. A single-slot buffer would coalesce
 * those into only the last stage, silently dropping earlier ones — so a queue
 * is used instead. A fresh render (theme change) resets readiness, and the
 * reloaded script re-announces, replaying the current stage.
 *
 * Note: this guarantees every stage is DELIVERED, not that each is on screen
 * long enough to perceive. On a fast warm-reuse path stages still arrive
 * back-to-back; making transient stages legible (a per-stage dwell) is a
 * separate product decision, intentionally out of scope here.
 */
export class PreviewLoadingPanel {
  private readonly panel: vscode.WebviewPanel;
  /** Cached SVG markup — read once, reused across theme re-renders. */
  private readonly svgMarkup: string;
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
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(panel: vscode.WebviewPanel, svgMarkup: string) {
    this.panel = panel;
    this.svgMarkup = svgMarkup;

    // Flush buffered stages as soon as the webview's listener is live, so stages
    // reported before the script ran (warm reuse) are delivered in order and
    // none is dropped.
    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((msg: { type?: string }) => {
        if (msg?.type === 'ready') {
          this.onWebviewReady();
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
  }

  /**
   * Create the loading panel. Reads and caches the brand SVG from
   * `media/preview-loading.svg` under the extension install path.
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
    return new PreviewLoadingPanel(panel, svgMarkup);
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
   * Mark the webview ready and flush any stages buffered before its listener was
   * live, in arrival order. If nothing was buffered (e.g. a theme re-render mid
   * pipeline), replay the current stage so the reloaded stepper isn't blank.
   */
  private onWebviewReady(): void {
    this.webviewReady = true;
    if (this.pendingStages.length > 0) {
      const queued = this.pendingStages;
      this.pendingStages = [];
      queued.forEach(stage => this.postStage(stage));
    } else if (this.currentStage) {
      this.postStage(this.currentStage);
    }
  }

  /** Dispose the panel and its theme-change subscription. */
  dispose(): void {
    this.disposables.forEach(d => d.dispose());
    this.disposables.length = 0;
    this.panel.dispose();
  }

  private postStage(stage: StageState): void {
    // Record the last delivered stage so a theme re-render can replay it.
    this.currentStage = stage;
    void this.panel.webview.postMessage({ type: 'stage', index: stage.index, total: stage.total, label: stage.label });
  }

  private render(): void {
    // A new HTML document means a new listener that hasn't registered yet, so
    // readiness resets until the reloaded script re-announces `ready`.
    this.webviewReady = false;
    const nonce = randomBytes(16).toString('base64');
    this.panel.webview.html = this.getHTML(nonce);
  }

  /**
   * Build the document. The CSP locks everything to the per-load `nonce`; the
   * SVG is inlined directly so it needs no `img-src`. Colors around the
   * illustration come from `var(--vscode-*)` so it tracks Light/Dark/High-Contrast.
   */
  getHTML(nonce: string): string {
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
    </style>
  </head>
  <body>
    <div class="illustration">${this.svgMarkup}</div>
    <h1 class="title">Agentforce is creating your Preview</h1>
    <div class="stage-label" id="stage-label">Preparing your preview...</div>
    <ol class="stepper" id="stepper"></ol>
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
}
