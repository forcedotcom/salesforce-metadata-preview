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
 * Controller for the "Agentforce Preview" loading webview. Opens immediately on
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
 *    change the HTML is regenerated with a fresh nonce and the current stage is
 *    re-posted.
 */
export class PreviewLoadingPanel {
  private readonly panel: vscode.WebviewPanel;
  /** Cached SVG markup — read once, reused across theme re-renders. */
  private readonly svgMarkup: string;
  private lastStage?: StageState;
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(panel: vscode.WebviewPanel, svgMarkup: string) {
    this.panel = panel;
    this.svgMarkup = svgMarkup;

    this.render();

    // Re-render with a fresh nonce on theme change and replay the current stage
    // so the stepper state survives the swap.
    this.disposables.push(
      vscode.window.onDidChangeActiveColorTheme(() => {
        this.render();
        if (this.lastStage) {
          this.postStage(this.lastStage);
        }
      })
    );
  }

  /**
   * Create the loading panel. Reads and caches the brand SVG from
   * `media/preview-loading.svg` under the extension install path.
   */
  static create(context: vscode.ExtensionContext): PreviewLoadingPanel {
    const panel = vscode.window.createWebviewPanel(
      'sf.metadata.preview.loading',
      'Agentforce Preview',
      vscode.ViewColumn.One,
      { enableScripts: true, localResourceRoots: [] }
    );
    const svgMarkup = readFileSync(join(context.extensionPath, 'media', 'preview-loading.svg'), 'utf8');
    return new PreviewLoadingPanel(panel, svgMarkup);
  }

  /** Advance the stepper to `Stage {index} of {total}` with the given label. */
  updateStage(index: number, total: number, label: string): void {
    this.lastStage = { index, total, label };
    this.postStage(this.lastStage);
  }

  /** Dispose the panel and its theme-change subscription. */
  dispose(): void {
    this.disposables.forEach(d => d.dispose());
    this.disposables.length = 0;
    this.panel.dispose();
  }

  private postStage(stage: StageState): void {
    void this.panel.webview.postMessage({ type: 'stage', index: stage.index, total: stage.total, label: stage.label });
  }

  private render(): void {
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
    <title>Agentforce Preview</title>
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
         line. Completed + active dots are filled; pending dots are muted. */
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
        background-color: var(--vscode-descriptionForeground);
        opacity: 0.4;
        flex: 0 0 auto;
        transition: all 0.2s ease;
      }
      .stepper li.done .dot,
      .stepper li.active .dot {
        background-color: var(--vscode-button-background);
        opacity: 1;
      }
      .stepper li.active .dot {
        width: 14px;
        height: 14px;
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
    </script>
  </body>
</html>`;
  }
}
