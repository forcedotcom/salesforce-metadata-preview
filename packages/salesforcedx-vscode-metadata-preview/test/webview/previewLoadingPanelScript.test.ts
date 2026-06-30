import { join } from 'node:path';
import * as vscode from 'vscode';
import { PreviewLoadingPanel } from '../../src/webview/previewLoadingPanel';

// The package root holds media/preview-loading.svg so the panel's runtime
// readFileSync resolves the real asset when we generate the HTML.
const PACKAGE_ROOT = join(__dirname, '..', '..');

/**
 * Pull the inline stepper `<script nonce=...>` body out of the panel's REAL
 * generated HTML, so this test exercises exactly the code we ship (not a copy).
 */
const extractStepperScript = (html: string): string => {
  // The stepper script is the one that addEventListener('message', ...). The
  // document has a single inline script; grab its body.
  const match = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
  if (!match) {
    throw new Error('Could not find the inline stepper script in the panel HTML');
  }
  return match[1];
};

/**
 * Minimal DOM that models the security-relevant difference between assigning a
 * value via `textContent` (safe — stored as inert text) and via `innerHTML`
 * (unsafe — parses markup and would run an <img onerror>). If a future refactor
 * swaps the label sink from textContent to innerHTML, the innerHTML setter here
 * "executes" the embedded onerror by setting window.__pwned, and elements with
 * an <img> tag would be materialised — both of which the assertions catch.
 */
class FakeElement {
  tagName: string;
  className = '';
  children: FakeElement[] = [];
  private _textContent = '';
  private _innerHTML = '';

  constructor(
    tagName: string,
    private readonly win: { __pwned?: boolean }
  ) {
    this.tagName = tagName.toUpperCase();
  }

  set textContent(value: string) {
    // Safe sink: inert text, never parsed as markup.
    this._textContent = value;
  }
  get textContent(): string {
    return this._textContent;
  }

  set innerHTML(value: string) {
    this._innerHTML = value;
    // Simulate the browser parsing markup: clearing is benign, but injecting an
    // <img src=x onerror=...> would fire the handler. Detect that hostile case.
    if (/onerror\s*=/.test(value)) {
      this.win.__pwned = true;
    }
    // Reset children to mimic innerHTML replacing content.
    this.children = [];
  }
  get innerHTML(): string {
    return this._innerHTML;
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }
}

describe('PreviewLoadingPanel inline stepper script (XSS regression)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.window.onDidChangeActiveColorTheme as jest.Mock).mockReturnValue({ dispose: jest.fn() });
  });

  const HOSTILE_LABEL = '<img src=x onerror="window.__pwned=1">';

  /**
   * Boot the real stepper script against the fake DOM and dispatch a `stage`
   * message carrying `label`. Returns the harness so tests can inspect the DOM.
   */
  const runScriptWithLabel = (label: string) => {
    const panelMock = {
      webview: { html: '', postMessage: jest.fn(), onDidReceiveMessage: jest.fn(() => ({ dispose: jest.fn() })) },
      dispose: jest.fn()
    };
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);
    PreviewLoadingPanel.create({ extensionPath: PACKAGE_ROOT } as unknown as vscode.ExtensionContext);

    const scriptBody = extractStepperScript(panelMock.webview.html as string);

    const win: { __pwned?: boolean } = {};
    const labelEl = new FakeElement('div', win);
    const stepperEl = new FakeElement('ol', win);

    const elementsById: Record<string, FakeElement> = {
      'stage-label': labelEl,
      stepper: stepperEl
    };

    let messageHandler: ((event: { data: unknown }) => void) | undefined;
    const fakeWindow = {
      ...win,
      addEventListener: (type: string, handler: (event: { data: unknown }) => void) => {
        if (type === 'message') {
          messageHandler = handler;
        }
      }
    };
    const fakeDocument = {
      getElementById: (id: string) => elementsById[id],
      createElement: (tag: string) => new FakeElement(tag, win)
    };

    // The script acquires the VS Code API and posts a `{type:'ready'}`
    // handshake; capture those posts to assert the handshake fires.
    const posted: unknown[] = [];
    const acquireVsCodeApi = () => ({ postMessage: (msg: unknown) => posted.push(msg) });

    // Run the shipped script with window/document/acquireVsCodeApi bound to the
    // fake DOM.
    // eslint-disable-next-line no-new-func
    new Function('window', 'document', 'acquireVsCodeApi', scriptBody)(fakeWindow, fakeDocument, acquireVsCodeApi);

    // Snapshot what was posted at clean load — before any stage message is
    // dispatched — so a test can prove `ready` fires on load, not only in
    // response to a message (the warm-reuse race depends on load-time announce).
    const postedOnLoad = [...posted];

    messageHandler?.({ data: { type: 'stage', index: 1, total: 1, label } });

    return { win: fakeWindow, labelEl, stepperEl, posted, postedOnLoad };
  };

  it('renders a hostile label as inert TEXT and never executes its markup', () => {
    const { win, labelEl, stepperEl } = runScriptWithLabel(HOSTILE_LABEL);

    // The onerror handler must never have fired.
    expect(win.__pwned).toBeUndefined();

    // The label is stored verbatim as textContent (the safe sink) with the
    // "(N/M)" count composed around it — never parsed as markup.
    expect(labelEl.textContent).toBe(HOSTILE_LABEL + ' (1/1)');

    // The dot bar carries no label text and materialises no <img> from the
    // hostile string — only inert <li>/<span> dots.
    const allElements: FakeElement[] = [];
    const collect = (el: FakeElement) => {
      allElements.push(el);
      el.children.forEach(collect);
    };
    collect(stepperEl);
    expect(allElements.some(el => el.tagName === 'IMG')).toBe(false);
    expect(allElements.some(el => el.textContent.includes('onerror'))).toBe(false);
  });

  it('does not assign the label through any innerHTML sink', () => {
    const { labelEl, stepperEl } = runScriptWithLabel(HOSTILE_LABEL);

    // innerHTML on the stepper is only ever cleared with '' (to reset the list);
    // the label never flows into an innerHTML sink. If a refactor routed the
    // label through innerHTML, this empty-string assertion would fail.
    expect(stepperEl.innerHTML).toBe('');
    expect(labelEl.innerHTML).toBe('');
  });

  it('posts a {type:"ready"} handshake at load so the host flushes the buffered first stage', () => {
    // Guards the warm-reuse fix end-to-end: the shipped script must announce
    // itself ON LOAD (not only in response to a message), which is what lets the
    // host deliver a stage reported before the listener was live. Asserting the
    // load-time snapshot would catch a refactor that moved the post inside the
    // message handler — that would still pass a "posted eventually" check while
    // silently regressing the race fix.
    const { postedOnLoad } = runScriptWithLabel('any');
    expect(postedOnLoad).toContainEqual({ type: 'ready' });
  });
});
