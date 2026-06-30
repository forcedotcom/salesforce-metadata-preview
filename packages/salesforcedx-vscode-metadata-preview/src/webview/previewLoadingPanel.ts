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
 * preview, renders a dynamic "Stage N of M" stepper that advances as the core
 * pipeline reports stages, and disposes on success (hand-off to Simple Browser)
 * or failure.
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
      .stage-count {
        font-size: 1.1rem;
        font-weight: 600;
        margin-bottom: 4px;
      }
      .stage-label {
        color: var(--vscode-descriptionForeground);
        margin-bottom: 20px;
      }
      .stepper {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 220px;
      }
      .stepper li {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--vscode-descriptionForeground);
      }
      .stepper li.active {
        color: var(--vscode-foreground);
        font-weight: 600;
      }
      .stepper li.done {
        color: var(--vscode-foreground);
      }
      .marker {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        border: 1px solid var(--vscode-descriptionForeground);
        font-size: 0.75rem;
      }
      .stepper li.active .marker {
        border-color: var(--vscode-button-background);
        background-color: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
      }
      .stepper li.done .marker {
        border-color: var(--vscode-button-background);
        color: var(--vscode-button-background);
      }
    </style>
  </head>
  <body>
    <div class="illustration">${this.svgMarkup}</div>
    <div class="stage-count" id="stage-count">Preparing your preview...</div>
    <div class="stage-label" id="stage-label"></div>
    <ol class="stepper" id="stepper"></ol>
    <script nonce="${nonce}">
      const countEl = document.getElementById('stage-count');
      const labelEl = document.getElementById('stage-label');
      const stepperEl = document.getElementById('stepper');

      window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || msg.type !== 'stage') {
          return;
        }
        countEl.textContent = 'Stage ' + msg.index + ' of ' + msg.total;
        labelEl.textContent = msg.label;

        stepperEl.innerHTML = '';
        for (let i = 1; i <= msg.total; i++) {
          const li = document.createElement('li');
          const marker = document.createElement('span');
          marker.className = 'marker';
          if (i < msg.index) {
            li.className = 'done';
            marker.textContent = '✓';
          } else if (i === msg.index) {
            li.className = 'active';
            marker.textContent = String(i);
          } else {
            marker.textContent = String(i);
          }
          li.appendChild(marker);
          const text = document.createElement('span');
          text.textContent = i === msg.index ? msg.label : 'Step ' + i;
          li.appendChild(text);
          stepperEl.appendChild(li);
        }
      });
    </script>
  </body>
</html>`;
  }
}
