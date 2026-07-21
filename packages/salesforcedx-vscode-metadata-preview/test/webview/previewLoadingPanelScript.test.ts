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
class FakeClassList {
  private readonly classes: Set<string>;
  constructor(initial: string) {
    this.classes = new Set(initial.split(/\s+/).filter(Boolean));
  }
  add(name: string): void {
    this.classes.add(name);
  }
  remove(name: string): void {
    this.classes.delete(name);
  }
  contains(name: string): boolean {
    return this.classes.has(name);
  }
}

class FakeElement {
  tagName: string;
  className = '';
  children: FakeElement[] = [];
  readonly classList: FakeClassList;
  private readonly listeners: Record<string, Array<() => void>> = {};
  private _textContent = '';
  private _innerHTML = '';

  constructor(
    tagName: string,
    private readonly win: { __pwned?: boolean },
    initialClass = ''
  ) {
    this.tagName = tagName.toUpperCase();
    this.className = initialClass;
    this.classList = new FakeClassList(initialClass);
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

  addEventListener(type: string, handler: () => void): void {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }
    this.listeners[type].push(handler);
  }

  /** Test helper: fire a registered listener (e.g. the retry button's click). */
  dispatch(type: string): void {
    (this.listeners[type] ?? []).forEach(h => h());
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
      onDidDispose: jest.fn(() => ({ dispose: jest.fn() })),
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

describe('PreviewLoadingPanel inline error script (XSS regression)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.window.onDidChangeActiveColorTheme as jest.Mock).mockReturnValue({ dispose: jest.fn() });
  });

  const HOSTILE = '<img src=x onerror="window.__pwned=1">';

  /**
   * Boot the REAL shipped error inline script (extracted from the panel's own
   * generated error HTML) against a fake DOM, then dispatch an `{type:'error'}`
   * payload. Returns the harness so tests can inspect the DOM + the posts.
   */
  const runErrorScript = (payload: {
    title: string;
    message: string;
    showRetry: boolean;
    detail?: string;
    showFixWithVibes?: boolean;
  }) => {
    const panelMock = {
      webview: { html: '', postMessage: jest.fn(), onDidReceiveMessage: jest.fn(() => ({ dispose: jest.fn() })) },
      onDidDispose: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    };
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);
    const panel = PreviewLoadingPanel.create({ extensionPath: PACKAGE_ROOT } as unknown as vscode.ExtensionContext);
    // Flip to the error layout so the shipped error HTML (and its script) is what
    // we boot — not a copy.
    panel.showError(
      {
        title: payload.title,
        message: payload.message,
        showRetry: payload.showRetry,
        detail: payload.detail,
        showFixWithVibes: payload.showFixWithVibes
      },
      jest.fn()
    );

    const scriptBody = extractStepperScript(panelMock.webview.html as string);

    const win: { __pwned?: boolean } = {};
    const titleEl = new FakeElement('h1', win);
    const messageEl = new FakeElement('p', win);
    const retryEl = new FakeElement('button', win, 'retry hidden');
    const fixVibesEl = new FakeElement('button', win, 'retry hidden');
    const stacktraceEl = new FakeElement('details', win, 'stacktrace hidden');
    const detailEl = new FakeElement('pre', win);

    const elementsById: Record<string, FakeElement> = {
      'error-title': titleEl,
      'error-message': messageEl,
      'error-retry': retryEl,
      'error-fix-vibes': fixVibesEl,
      'error-stacktrace': stacktraceEl,
      'error-detail': detailEl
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

    const posted: unknown[] = [];
    const acquireVsCodeApi = () => ({ postMessage: (msg: unknown) => posted.push(msg) });

    new Function('window', 'document', 'acquireVsCodeApi', scriptBody)(fakeWindow, fakeDocument, acquireVsCodeApi);

    const postedOnLoad = [...posted];
    messageHandler?.({ data: { type: 'error', ...payload } });

    return { win: fakeWindow, titleEl, messageEl, retryEl, fixVibesEl, stacktraceEl, detailEl, posted, postedOnLoad };
  };

  it('renders a hostile message AND hostile detail as inert TEXT and never executes their markup', () => {
    const { win, messageEl, detailEl } = runErrorScript({
      title: 'Failed to load Preview.',
      message: HOSTILE,
      showRetry: true,
      detail: HOSTILE
    });

    // Neither the message nor the detail onerror handler ever fired.
    expect(win.__pwned).toBeUndefined();

    // Both server strings land verbatim in the safe textContent sink.
    expect(messageEl.textContent).toBe(HOSTILE);
    expect(detailEl.textContent).toBe(HOSTILE);
  });

  it('materialises no <img> and routes no server string through an innerHTML sink', () => {
    const { titleEl, messageEl, detailEl, stacktraceEl, retryEl } = runErrorScript({
      title: 'Failed to load Preview.',
      message: HOSTILE,
      showRetry: true,
      detail: HOSTILE
    });

    // No element carries the hostile string through innerHTML (it is only ever
    // written via textContent). All innerHTML sinks stay empty.
    for (const el of [titleEl, messageEl, detailEl, stacktraceEl, retryEl]) {
      expect(el.innerHTML).toBe('');
    }
    // No <img> was ever created from the payload.
    const created = [titleEl, messageEl, detailEl, stacktraceEl, retryEl];
    expect(created.some(el => el.tagName === 'IMG')).toBe(false);
  });

  it('un-hides the Retry button only when showRetry is true, and the stack-trace only when detail is present', () => {
    const shown = runErrorScript({ title: 't', message: 'm', showRetry: true, detail: 'Error: boom' });
    expect(shown.retryEl.classList.contains('hidden')).toBe(false);
    expect(shown.stacktraceEl.classList.contains('hidden')).toBe(false);

    const hidden = runErrorScript({ title: 't', message: 'm', showRetry: false });
    expect(hidden.retryEl.classList.contains('hidden')).toBe(true);
    expect(hidden.stacktraceEl.classList.contains('hidden')).toBe(true);
    // With no detail, the <pre> stays empty (no server string leaked in).
    expect(hidden.detailEl.textContent).toBe('');
  });

  it('posts {type:"retry"} when the Retry button is clicked (wired via addEventListener, no inline on*)', () => {
    const { retryEl, posted } = runErrorScript({ title: 't', message: 'm', showRetry: true });
    retryEl.dispatch('click');
    expect(posted).toContainEqual({ type: 'retry' });
  });

  it('posts a {type:"ready"} handshake on load so the host re-posts the error payload', () => {
    const { postedOnLoad } = runErrorScript({ title: 't', message: 'm', showRetry: false });
    expect(postedOnLoad).toContainEqual({ type: 'ready' });
  });

  it('un-hides the Fix with Vibes button ONLY when showFixWithVibes is true', () => {
    const { fixVibesEl } = runErrorScript({
      title: 't',
      message: 'm',
      showRetry: false,
      detail: 'MyClass.cls: Unexpected token (42:0)',
      showFixWithVibes: true
    });
    expect(fixVibesEl.classList.contains('hidden')).toBe(false);
  });

  it('keeps the Fix with Vibes button hidden for a non-deploy failure that carries detail but no flag', () => {
    // A preview-org lifecycle failure surfaces `detail` (its cause stack) but is
    // not agent-repairable, so the button must stay hidden — gated on the flag,
    // not on `detail` presence.
    const { fixVibesEl, stacktraceEl } = runErrorScript({
      title: 't',
      message: 'm',
      showRetry: false,
      detail: 'Error: org expired\n    at somewhere',
      showFixWithVibes: undefined
    });
    // The stack trace is shown (detail present) but the button is not.
    expect(stacktraceEl.classList.contains('hidden')).toBe(false);
    expect(fixVibesEl.classList.contains('hidden')).toBe(true);
  });

  it('keeps the Fix with Vibes button hidden when there is no detail', () => {
    const { fixVibesEl } = runErrorScript({ title: 't', message: 'm', showRetry: false, showFixWithVibes: false });
    expect(fixVibesEl.classList.contains('hidden')).toBe(true);
  });

  it('posts {type:"fix-with-vibes", text} with the detail text when the button is clicked', () => {
    const detail = 'MyClass.cls: Unexpected token (42:0)';
    const { fixVibesEl, posted } = runErrorScript({
      title: 't',
      message: 'm',
      showRetry: false,
      detail,
      showFixWithVibes: true
    });
    fixVibesEl.dispatch('click');
    expect(posted).toContainEqual({ type: 'fix-with-vibes', text: detail });
  });
});
