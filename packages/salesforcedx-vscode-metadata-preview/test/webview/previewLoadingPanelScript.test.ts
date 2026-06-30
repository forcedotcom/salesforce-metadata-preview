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
    const panelMock = { webview: { html: '', postMessage: jest.fn() }, dispose: jest.fn() };
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);
    PreviewLoadingPanel.create({ extensionPath: PACKAGE_ROOT } as unknown as vscode.ExtensionContext);

    const scriptBody = extractStepperScript(panelMock.webview.html as string);

    const win: { __pwned?: boolean } = {};
    const countEl = new FakeElement('div', win);
    const labelEl = new FakeElement('div', win);
    const stepperEl = new FakeElement('ol', win);

    const elementsById: Record<string, FakeElement> = {
      'stage-count': countEl,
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

    // Run the shipped script with window/document bound to the fake DOM.
    // eslint-disable-next-line no-new-func
    new Function('window', 'document', scriptBody)(fakeWindow, fakeDocument);

    messageHandler?.({ data: { type: 'stage', index: 1, total: 1, label } });

    return { win: fakeWindow, countEl, labelEl, stepperEl };
  };

  it('renders a hostile label as inert TEXT and never executes its markup', () => {
    const { win, labelEl, stepperEl } = runScriptWithLabel(HOSTILE_LABEL);

    // The onerror handler must never have fired.
    expect(win.__pwned).toBeUndefined();

    // The label is stored verbatim as textContent (the safe sink), not parsed.
    expect(labelEl.textContent).toBe(HOSTILE_LABEL);

    // The active step's label span holds the raw string as text, with no child
    // <img> element materialised from it.
    const allElements: FakeElement[] = [];
    const collect = (el: FakeElement) => {
      allElements.push(el);
      el.children.forEach(collect);
    };
    collect(stepperEl);
    const activeLabelSpan = allElements.find(el => el.textContent === HOSTILE_LABEL);
    expect(activeLabelSpan).toBeDefined();
    expect(allElements.some(el => el.tagName === 'IMG')).toBe(false);
  });

  it('does not assign the label through any innerHTML sink', () => {
    const { labelEl, stepperEl } = runScriptWithLabel(HOSTILE_LABEL);

    // innerHTML on the stepper is only ever cleared with '' (to reset the list);
    // the label never flows into an innerHTML sink. If a refactor routed the
    // label through innerHTML, this empty-string assertion would fail.
    expect(stepperEl.innerHTML).toBe('');
    expect(labelEl.innerHTML).toBe('');
  });
});
