import { join } from 'node:path';
import * as vscode from 'vscode';
import { PreviewLoadingPanel } from '../../src/webview/previewLoadingPanel';
import { ErrorView } from '../../src/webview/previewErrorView';

// The package root holds media/preview-loading.svg; stub extensionPath to it so
// the panel's runtime readFileSync resolves the real asset.
const PACKAGE_ROOT = join(__dirname, '..', '..');

// The panel mock captures the webview's onDidReceiveMessage handler so a test
// can simulate the inline script's `{type:'ready'}` handshake, and exposes a
// `fireReady()` helper to do so.
const createPanelMock = () => {
  let messageHandler: ((msg: unknown) => void) | undefined;
  let disposeHandler: (() => void) | undefined;
  return {
    iconPath: undefined as vscode.IconPath | undefined,
    webview: {
      html: '',
      postMessage: jest.fn(async () => true),
      onDidReceiveMessage: jest.fn((handler: (msg: unknown) => void) => {
        messageHandler = handler;
        return { dispose: jest.fn() };
      })
    },
    onDidDispose: jest.fn((handler: () => void) => {
      disposeHandler = handler;
      return { dispose: jest.fn() };
    }),
    dispose: jest.fn(),
    fireReady: () => messageHandler?.({ type: 'ready' }),
    // Simulate an arbitrary inbound webview message (e.g. {type:'retry'} or a
    // bogus one) reaching the panel's single onDidReceiveMessage handler.
    fireMessage: (msg: unknown) => messageHandler?.(msg),
    // Simulate the user closing the editor tab (VS Code fires onDidDispose).
    fireUserClose: () => disposeHandler?.()
  };
};

const createContext = () => ({ extensionPath: PACKAGE_ROOT }) as unknown as vscode.ExtensionContext;

describe('PreviewLoadingPanel', () => {
  let themeHandlers: Array<() => void>;

  beforeEach(() => {
    jest.clearAllMocks();
    themeHandlers = [];
    (vscode.window.createWebviewPanel as jest.Mock).mockImplementation(() => createPanelMock());
    (vscode.window.onDidChangeActiveColorTheme as jest.Mock).mockImplementation((handler: () => void) => {
      themeHandlers.push(handler);
      return { dispose: jest.fn() };
    });
  });

  it('creates a webview panel with the correct viewType, title, and column', () => {
    PreviewLoadingPanel.create(createContext());

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      'sf.metadata.preview.loading',
      'Preview',
      vscode.ViewColumn.One,
      { enableScripts: true, localResourceRoots: [] }
    );
  });

  it('brands the editor tab with the built-in `play` codicon (a ThemeIcon, no shipped asset)', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());

    expect(panelMock.iconPath).toBeInstanceOf(vscode.ThemeIcon);
    expect((panelMock.iconPath as vscode.ThemeIcon).id).toBe('play');
  });

  it('renders a strict CSP with default-src none and a nonce', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());

    const html = panelMock.webview.html as string;
    expect(html).toContain("default-src 'none'");
    expect(html).toMatch(/style-src 'nonce-[^']+'/);
    expect(html).toMatch(/script-src 'nonce-[^']+'/);
    // The same nonce gates the <style> and <script> tags.
    const nonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
    expect(nonce).toBeTruthy();
    expect(html).toContain(`<style nonce="${nonce}">`);
    expect(html).toContain(`<script nonce="${nonce}">`);
  });

  it('inlines the brand SVG read from media/preview-loading.svg, the static title, and the dot-bar scaffold', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());

    const html = panelMock.webview.html as string;
    // Stable markers from the real SVG asset.
    expect(html).toContain('viewBox="0 0 300 192"');
    expect(html).toContain('paint0_linear_5831_120765');
    // The big static title, the dynamic message line, and the dot-bar container.
    expect(html).toContain('Your preview org is on its way');
    expect(html).toContain('id="stage-label"');
    expect(html).toContain('id="stepper"');
    // #stage-label is a polite live region so each stage change is announced to a
    // screen reader (the decorative spinner is aria-hidden to avoid redundancy).
    expect(html).toMatch(/id="stage-label"[^>]*role="status"[^>]*aria-live="polite"/);
  });

  it('renders the ambient loading spinner (pure-CSS ring, no shipped asset, theme-tokened)', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());

    const html = panelMock.webview.html as string;
    // The spin element + its keyframes animation live inline (no img-src needed).
    // Decorative (aria-hidden): #stage-label carries progress to assistive tech.
    expect(html).toContain('class="spinner" aria-hidden="true"');
    expect(html).toContain('@keyframes spin');
    expect(html).toContain('animation: spin 1s linear infinite');
    // Honors reduced-motion: the ring stops spinning and closes to a static dot.
    expect(html).toContain('@media (prefers-reduced-motion: reduce)');
    // Tracks the theme via the same button token the stepper rings use.
    expect(html).toContain('border: 4px solid var(--vscode-button-background)');
  });

  it('uses only var(--vscode-*) colors around the illustration (theme-agnostic)', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());

    const html = panelMock.webview.html as string;
    expect(html).toContain('var(--vscode-foreground)');
    expect(html).toContain('var(--vscode-editor-background)');
    expect(html).toContain('var(--vscode-button-background)');
  });

  it('updateStage posts a stage message with index/total/label once the webview is ready', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    panelMock.fireReady();
    panel.updateStage(2, 3, 'foo');

    expect(panelMock.webview.postMessage).toHaveBeenCalledWith({ type: 'stage', index: 2, total: 3, label: 'foo' });
  });

  it('buffers a stage reported BEFORE the webview is ready and flushes it on the ready handshake', () => {
    // Warm-org reuse race: the first stage is reported within milliseconds of
    // creating the panel, before the inline script registered its listener.
    // The post must be withheld until `ready`, then delivered — never dropped.
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    panel.updateStage(1, 2, 'Reusing your existing preview org');

    // Nothing posted yet — the listener isn't live.
    expect(panelMock.webview.postMessage).not.toHaveBeenCalled();

    // The script announces itself; the buffered stage is flushed exactly once.
    panelMock.fireReady();
    expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
      type: 'stage',
      index: 1,
      total: 2,
      label: 'Reusing your existing preview org'
    });
  });

  it('flushes EVERY stage buffered before ready, in order (no coalescing)', () => {
    // The coalescing bug: on a warm-org reuse both stages fire within
    // milliseconds, before the webview listener is live. A single-slot buffer
    // kept only the latest, so stage 1 ("Reusing...") was silently dropped and
    // the user jumped straight to 2/2. Every buffered stage must survive and be
    // delivered in arrival order.
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    panel.updateStage(1, 2, 'Reusing your existing preview org');
    panel.updateStage(2, 2, 'Grabbing the metadata URL');

    // Nothing posted yet — the listener isn't live.
    expect(panelMock.webview.postMessage).not.toHaveBeenCalled();

    panelMock.fireReady();

    // BOTH stages are delivered, in order — not coalesced to the last.
    expect(panelMock.webview.postMessage).toHaveBeenCalledTimes(2);
    expect(panelMock.webview.postMessage).toHaveBeenNthCalledWith(1, {
      type: 'stage',
      index: 1,
      total: 2,
      label: 'Reusing your existing preview org'
    });
    expect(panelMock.webview.postMessage).toHaveBeenNthCalledWith(2, {
      type: 'stage',
      index: 2,
      total: 2,
      label: 'Grabbing the metadata URL'
    });
  });

  it('replays only the latest delivered stage on theme change after a multi-stage flush', () => {
    // After several stages have been delivered, a theme re-render must replay
    // just the current (last) stage — not re-run the whole buffered sequence.
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    panel.updateStage(1, 2, 'Reusing your existing preview org');
    panel.updateStage(2, 2, 'Grabbing the metadata URL');
    panelMock.fireReady();
    (panelMock.webview.postMessage as jest.Mock).mockClear();

    themeHandlers.forEach(h => h());
    panelMock.fireReady();

    // Only the latest stage replays — the pending queue was already drained.
    expect(panelMock.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
      type: 'stage',
      index: 2,
      total: 2,
      label: 'Grabbing the metadata URL'
    });
  });

  it('re-renders with a fresh nonce and replays the current stage when the reloaded script re-announces ready', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    const firstHtml = panelMock.webview.html as string;
    const firstNonce = firstHtml.match(/script-src 'nonce-([^']+)'/)?.[1];

    panelMock.fireReady();
    panel.updateStage(1, 2, 'org');
    (panelMock.webview.postMessage as jest.Mock).mockClear();

    // Fire the registered theme-change handler: a fresh render resets readiness,
    // so no stage is replayed until the reloaded script announces `ready` again.
    themeHandlers.forEach(h => h());

    const secondHtml = panelMock.webview.html as string;
    const secondNonce = secondHtml.match(/script-src 'nonce-([^']+)'/)?.[1];
    expect(secondNonce).toBeTruthy();
    expect(secondNonce).not.toBe(firstNonce);
    expect(panelMock.webview.postMessage).not.toHaveBeenCalled();

    // The reloaded inline script re-announces; the current stage replays.
    panelMock.fireReady();
    expect(panelMock.webview.postMessage).toHaveBeenCalledWith({ type: 'stage', index: 1, total: 2, label: 'org' });
  });

  it('does not post on the ready handshake or theme change when no stage has been reported yet', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());
    (panelMock.webview.postMessage as jest.Mock).mockClear();

    // Neither the readiness handshake (nothing buffered) nor a theme re-render
    // fabricates a stage post.
    panelMock.fireReady();
    themeHandlers.forEach(h => h());

    expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
  });

  it('dispose disposes the panel and its theme subscription', () => {
    const panelMock = createPanelMock();
    const themeDisposable = { dispose: jest.fn() };
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);
    (vscode.window.onDidChangeActiveColorTheme as jest.Mock).mockReturnValue(themeDisposable);

    const panel = PreviewLoadingPanel.create(createContext());
    panel.dispose();

    expect(panelMock.dispose).toHaveBeenCalledTimes(1);
    expect(themeDisposable.dispose).toHaveBeenCalledTimes(1);
  });

  describe('disposal lifecycle (user tab-close vs host dispose)', () => {
    it('dispose is idempotent: a second call does not re-dispose the webview', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.dispose();
      panel.dispose();

      expect(panelMock.dispose).toHaveBeenCalledTimes(1);
    });

    it('a user closing the tab fires the onDidUserClose callback and releases subscriptions', () => {
      const panelMock = createPanelMock();
      const themeDisposable = { dispose: jest.fn() };
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);
      (vscode.window.onDidChangeActiveColorTheme as jest.Mock).mockReturnValue(themeDisposable);

      const panel = PreviewLoadingPanel.create(createContext());
      const onClose = jest.fn();
      panel.onDidUserClose(onClose);

      panelMock.fireUserClose();

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(themeDisposable.dispose).toHaveBeenCalledTimes(1);
    });

    it('host dispose() does NOT invoke the onDidUserClose callback', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      const onClose = jest.fn();
      panel.onDidUserClose(onClose);

      panel.dispose();

      expect(onClose).not.toHaveBeenCalled();
    });

    it('a user close before dispose() makes the later dispose() a no-op (no double teardown)', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panelMock.fireUserClose();
      panel.dispose();

      // The webview was never explicitly disposed by us — VS Code already tore it
      // down on the user close — and our guard prevents a second teardown.
      expect(panelMock.dispose).not.toHaveBeenCalled();
    });

    it('updateStage after a user close is a no-op, not a post at a disposed webview', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panelMock.fireReady();
      panelMock.fireUserClose();
      (panelMock.webview.postMessage as jest.Mock).mockClear();

      panel.updateStage(2, 3, 'Deploying');

      expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
    });

    it('showError after a user close does not post at the disposed webview', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panelMock.fireReady();
      panelMock.fireUserClose();
      (panelMock.webview.postMessage as jest.Mock).mockClear();

      panel.showError({ title: 'x', message: 'y', showRetry: true }, jest.fn());
      panelMock.fireReady();

      expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
    });

    it('a theme change after a user close does not re-render (no html set on a disposed webview)', () => {
      const panelMock = createPanelMock();
      let themeHandler: (() => void) | undefined;
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);
      (vscode.window.onDidChangeActiveColorTheme as jest.Mock).mockImplementation((handler: () => void) => {
        themeHandler = handler;
        return { dispose: jest.fn() };
      });

      PreviewLoadingPanel.create(createContext());
      panelMock.fireUserClose();
      panelMock.webview.html = '';

      themeHandler?.();

      expect(panelMock.webview.html).toBe('');
    });
  });

  it('two panels render with distinct nonces', () => {
    const panelA = createPanelMock();
    const panelB = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValueOnce(panelA).mockReturnValueOnce(panelB);

    PreviewLoadingPanel.create(createContext());
    PreviewLoadingPanel.create(createContext());

    const nonceA = (panelA.webview.html as string).match(/script-src 'nonce-([^']+)'/)?.[1];
    const nonceB = (panelB.webview.html as string).match(/script-src 'nonce-([^']+)'/)?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceB).toBeTruthy();
    expect(nonceA).not.toBe(nonceB);
  });

  describe('showError (error render mode)', () => {
    const view = (overrides: Partial<ErrorView> = {}): ErrorView => ({
      title: 'Server Time-out! Failed to load Preview Org.',
      message: 'Preview is temporarily unavailable',
      showRetry: false,
      ...overrides
    });

    it('swaps the panel to the error layout: error SVG, mapped title, and reason body', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn());

      const html = panelMock.webview.html as string;
      // Stable marker from the real error SVG asset (distinct from the loading SVG).
      expect(html).toContain('paint0_linear_5931_132117');
      // The layout scaffold carries the title/message/detail element ids; the
      // actual strings arrive via the posted payload (textContent), not the HTML.
      expect(html).toContain('id="error-title"');
      expect(html).toContain('id="error-message"');
      expect(html).toContain('id="error-detail"');
      // The loading stepper scaffold AND the ambient spinner are gone — the
      // error state is static (a spinning ring next to a failure would misread).
      expect(html).not.toContain('id="stepper"');
      expect(html).not.toContain('class="spinner"');
    });

    it('keeps the strict CSP and mints a fresh nonce for the error layout', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      const loadingNonce = (panelMock.webview.html as string).match(/script-src 'nonce-([^']+)'/)?.[1];

      panel.showError(view(), jest.fn());
      const html = panelMock.webview.html as string;
      expect(html).toContain("default-src 'none'");
      const errorNonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
      expect(errorNonce).toBeTruthy();
      expect(errorNonce).not.toBe(loadingNonce);
      expect(html).toContain(`<style nonce="${errorNonce}">`);
      expect(html).toContain(`<script nonce="${errorNonce}">`);
    });

    it('maps the Figma crimson title to the theme token (var(--vscode-errorForeground))', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn());

      expect(panelMock.webview.html as string).toContain('var(--vscode-errorForeground)');
    });

    it('posts the full error payload on the ready handshake in error mode', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view({ showRetry: true, detail: 'Error: boom' }), jest.fn());
      panelMock.fireReady();

      expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
        type: 'error',
        title: 'Server Time-out! Failed to load Preview Org.',
        message: 'Preview is temporarily unavailable',
        showRetry: true,
        detail: 'Error: boom'
      });
    });

    it('renders a Retry button and stack-trace section in the DOM scaffold regardless of flags (visibility is toggled by the script)', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      // Both controls exist in markup and default to the `hidden` class; the
      // inline script un-hides them from the payload (asserted in the script test).
      panel.showError(view({ showRetry: false }), jest.fn());
      const html = panelMock.webview.html as string;
      expect(html).toContain('id="error-retry"');
      expect(html).toContain('class="retry hidden"');
      expect(html).toContain('id="error-stacktrace"');
      expect(html).toContain('class="stacktrace hidden"');
    });

    it('renders the Fix with Vibes button in the DOM scaffold, hidden by default', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn());
      const html = panelMock.webview.html as string;
      expect(html).toContain('id="error-fix-vibes"');
      expect(html).toContain('Fix with Vibes');
    });

    it('makes the stack-trace <pre> scrollable (max-height + overflow-y) for long deploy summaries', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn());
      const html = panelMock.webview.html as string;
      expect(html).toContain('max-height: 240px');
      expect(html).toContain('overflow-y: auto');
    });

    it('posts showFixWithVibes on the error payload so the script can gate the button', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view({ detail: 'MyClass.cls: Unexpected token (42:0)', showFixWithVibes: true }), jest.fn());
      panelMock.fireReady();

      expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
        type: 'error',
        title: 'Server Time-out! Failed to load Preview Org.',
        message: 'Preview is temporarily unavailable',
        showRetry: false,
        detail: 'MyClass.cls: Unexpected token (42:0)',
        showFixWithVibes: true
      });
    });

    it('invokes onFixWithVibes with no payload on a {type:"fix-with-vibes"} message, but NOT on an unknown message', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const onFixWithVibes = jest.fn();
      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn(), onFixWithVibes);

      panelMock.fireMessage({ type: 'bogus', text: 'nope' });
      expect(onFixWithVibes).not.toHaveBeenCalled();

      // Intent only: any text the webview sends along is ignored, never forwarded.
      panelMock.fireMessage({ type: 'fix-with-vibes', text: 'attacker supplied' });
      expect(onFixWithVibes).toHaveBeenCalledTimes(1);
      expect(onFixWithVibes).toHaveBeenCalledWith();
    });

    it.each(['sending', 'handedOff', 'unavailable'] as const)(
      'ignores a {type:"fix-with-vibes"} message while the button is %s, so a double click cannot hand off twice',
      fixState => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const onFixWithVibes = jest.fn();
        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view({ showFixWithVibes: true }), jest.fn(), onFixWithVibes);
        panel.updateErrorView({ fixState });

        panelMock.fireMessage({ type: 'fix-with-vibes' });
        expect(onFixWithVibes).not.toHaveBeenCalled();

        panel.updateErrorView({ fixState: 'idle' });
        panelMock.fireMessage({ type: 'fix-with-vibes' });
        expect(onFixWithVibes).toHaveBeenCalledTimes(1);
      }
    );

    describe('updateErrorView', () => {
      it('merges the patch into the current view and posts it once the webview is ready', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view({ showRetry: true, showFixWithVibes: true, detail: 'd' }), jest.fn(), jest.fn());
        panelMock.fireReady();
        (panelMock.webview.postMessage as jest.Mock).mockClear();

        panel.updateErrorView({ fixState: 'handedOff', notice: 'Sent to Agentforce Vibes' });

        expect(panelMock.webview.postMessage).toHaveBeenCalledTimes(1);
        expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
          type: 'error',
          title: 'Server Time-out! Failed to load Preview Org.',
          message: 'Preview is temporarily unavailable',
          showRetry: true,
          detail: 'd',
          showFixWithVibes: true,
          fixState: 'handedOff',
          notice: 'Sent to Agentforce Vibes'
        });
      });

      it('does not reload the document: the HTML is left as showError rendered it', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        const html = panelMock.webview.html;
        panelMock.fireReady();

        panel.updateErrorView({ notice: 'x' });
        expect(panelMock.webview.html).toBe(html);
      });

      it('posts nothing before the ready handshake, then the handshake carries the merged view', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        panel.updateErrorView({ fixState: 'sending', notice: 'Sending' });
        expect(panelMock.webview.postMessage).not.toHaveBeenCalled();

        panelMock.fireReady();
        expect(panelMock.webview.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'error', fixState: 'sending', notice: 'Sending' })
        );
      });

      it('accumulates successive patches', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        panelMock.fireReady();
        panel.updateErrorView({ fixState: 'sending' });
        panel.updateErrorView({ notice: 'later' });

        expect(panelMock.webview.postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({ fixState: 'sending', notice: 'later' })
        );
      });

      it('is a no-op in loading mode, so a late update cannot resurrect an error screen', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.updateErrorView({ notice: 'late' });
        panelMock.fireReady();

        expect(panelMock.webview.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
      });

      it('is a no-op after the panel went back to loading', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        panelMock.fireReady();
        panel.showLoading();
        panelMock.fireReady();
        (panelMock.webview.postMessage as jest.Mock).mockClear();

        panel.updateErrorView({ notice: 'late' });
        expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
      });

      // A Fix with Vibes hand-off can finish after its panel is gone; the host relies on this.
      it('is a no-op after the user closed the tab', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        panelMock.fireReady();
        panelMock.fireUserClose();
        (panelMock.webview.postMessage as jest.Mock).mockClear();

        panel.updateErrorView({ fixState: 'handedOff', notice: 'late' });
        expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
      });

      it('is a no-op after the host disposed the panel', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        panelMock.fireReady();
        panel.dispose();
        (panelMock.webview.postMessage as jest.Mock).mockClear();

        panel.updateErrorView({ fixState: 'handedOff', notice: 'late' });
        expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
      });

      it('survives a theme re-render: the merged view is re-posted on the re-announced ready', () => {
        const panelMock = createPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

        const panel = PreviewLoadingPanel.create(createContext());
        panel.showError(view(), jest.fn());
        panelMock.fireReady();
        panel.updateErrorView({ fixState: 'handedOff', notice: 'Waiting' });
        (panelMock.webview.postMessage as jest.Mock).mockClear();

        themeHandlers.forEach(h => h());
        panelMock.fireReady();

        expect(panelMock.webview.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'error', fixState: 'handedOff', notice: 'Waiting' })
        );
      });
    });

    it('renders the status line in the DOM scaffold, empty but never display:none', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn());
      const html = panelMock.webview.html as string;
      // A live region must already be in the accessibility tree for its updates to be announced.
      expect(html).toContain('<p class="notice" id="error-notice" role="status" aria-live="polite"></p>');
      expect(html).not.toContain('stop-auto');
      expect(html).toContain('id="error-fix-vibes-label"');
    });

    it('describes the Fix with Vibes button by the status line and gives it a visible focus ring', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), jest.fn());
      const html = panelMock.webview.html as string;
      expect(html).toMatch(/<button class="fix-vibes hidden" id="error-fix-vibes"[^>]*aria-describedby="error-notice"/);
      expect(html).toContain('.fix-vibes:focus-visible');
      expect(html).toContain('var(--vscode-focusBorder)');
      // Disabled through aria-disabled only, so the button keeps focus.
      expect(html).toContain(".fix-vibes[aria-disabled='true']");
      expect(html).not.toContain('.fix-vibes:disabled');
    });

    it('ignores a {type:"fix-with-vibes"} message while still in loading mode (whitelist guard)', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.updateStage(1, 1, 'x');
      // No showError yet — mode is 'loading', so a stray fix-with-vibes is a no-op.
      expect(() => panelMock.fireMessage({ type: 'fix-with-vibes' })).not.toThrow();
    });

    it('invokes the onRetry callback on a {type:"retry"} message but NOT on an unknown message', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const onRetry = jest.fn();
      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view(), onRetry);

      panelMock.fireMessage({ type: 'bogus' });
      expect(onRetry).not.toHaveBeenCalled();

      panelMock.fireMessage({ type: 'retry' });
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('ignores a {type:"retry"} message while still in loading mode (whitelist guard)', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      // No showError yet — the panel is in loading mode. A stray retry must be a
      // no-op (there is no callback and mode !== 'error').
      panel.updateStage(1, 1, 'x');
      // Registering an onRetry only happens via showError; fire retry before that.
      expect(() => panelMock.fireMessage({ type: 'retry' })).not.toThrow();
    });

    it('error view survives a theme re-render: fresh nonce, error HTML re-emitted, payload re-posted on re-announced ready', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(view({ detail: 'Error: boom' }), jest.fn());
      const firstNonce = (panelMock.webview.html as string).match(/script-src 'nonce-([^']+)'/)?.[1];
      panelMock.fireReady();
      (panelMock.webview.postMessage as jest.Mock).mockClear();

      // Fire the theme handler: the error HTML re-renders with a fresh nonce and
      // readiness resets — nothing is posted until the reloaded script announces.
      themeHandlers.forEach(h => h());
      const secondHtml = panelMock.webview.html as string;
      const secondNonce = secondHtml.match(/script-src 'nonce-([^']+)'/)?.[1];
      expect(secondNonce).toBeTruthy();
      expect(secondNonce).not.toBe(firstNonce);
      // Still the error layout (not loading).
      expect(secondHtml).toContain('id="error-title"');
      expect(secondHtml).not.toContain('id="stepper"');
      expect(panelMock.webview.postMessage).not.toHaveBeenCalled();

      // The reloaded error script re-announces; the error payload is re-posted.
      panelMock.fireReady();
      expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
        type: 'error',
        title: 'Server Time-out! Failed to load Preview Org.',
        message: 'Preview is temporarily unavailable',
        showRetry: false,
        detail: 'Error: boom'
      });
    });
  });

  describe('showLoading (retry: error → loading swap)', () => {
    const errView: ErrorView = {
      title: 'Server Time-out! Failed to load Preview Org.',
      message: 'Preview is temporarily unavailable',
      showRetry: true
    };

    it('swaps the error layout back to the loading stepper with a fresh nonce (stepper + spinner return, error scaffold gone)', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(errView, jest.fn());
      const errorNonce = (panelMock.webview.html as string).match(/script-src 'nonce-([^']+)'/)?.[1];

      panel.showLoading();
      const html = panelMock.webview.html as string;

      // Back to the loading document: title, stepper scaffold, and ambient spinner.
      expect(html).toContain('Your preview org is on its way');
      expect(html).toContain('id="stepper"');
      expect(html).toContain('class="spinner" aria-hidden="true"');
      // The error scaffold is gone.
      expect(html).not.toContain('id="error-title"');
      // A fresh nonce was minted for the re-render (readiness reset like showError).
      const loadingNonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
      expect(loadingNonce).toBeTruthy();
      expect(loadingNonce).not.toBe(errorNonce);
    });

    it('drives the stepper again after the swap: updateStage posts a stage once the reloaded script is ready', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(errView, jest.fn());
      panel.showLoading();
      (panelMock.webview.postMessage as jest.Mock).mockClear();

      // The reloaded loading script announces itself; the re-run's first stage posts.
      panelMock.fireReady();
      panel.updateStage(1, 3, 'Creating a new preview org');

      expect(panelMock.webview.postMessage).toHaveBeenCalledWith({
        type: 'stage',
        index: 1,
        total: 3,
        label: 'Creating a new preview org'
      });
    });

    it('drops the failed run last stage so the ready handshake does not replay a stale "Stage N of M"', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      panelMock.fireReady();
      // A stage from the run that then failed, recorded as the current stage.
      panel.updateStage(2, 4, 'Deploying metadata to the preview org');
      panel.showError(errView, jest.fn());
      panel.showLoading();
      (panelMock.webview.postMessage as jest.Mock).mockClear();

      // The reloaded loading script announces ready, but the stale stage was
      // cleared, so nothing replays until the re-run reports its own first stage.
      panelMock.fireReady();
      expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
    });

    it('drops a BUFFERED pre-ready stage (pendingStages), not just currentStage, so retry does not replay it', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const panel = PreviewLoadingPanel.create(createContext());
      // Report a stage BEFORE the webview announces ready: it buffers into
      // pendingStages (the warm-reuse race) and never sets currentStage.
      panel.updateStage(1, 4, 'Creating a new preview org');
      // The run fails before that loading doc ever readied; showError does not
      // clear the buffered stage, and the error doc's ready handshake never
      // flushes it (it posts the error and returns).
      panel.showError(errView, jest.fn());
      panel.showLoading();
      (panelMock.webview.postMessage as jest.Mock).mockClear();

      // The reloaded loading doc readies. Without showLoading's pendingStages
      // clear, this handshake would flush the stale buffered "Stage 1 of 4" from
      // the failed run before the re-run reports its own first stage.
      panelMock.fireReady();
      expect(panelMock.webview.postMessage).not.toHaveBeenCalled();
    });

    it('clears the error callbacks: a {type:"retry"} message after the swap is a no-op (mode is loading again)', () => {
      const panelMock = createPanelMock();
      (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

      const onRetry = jest.fn();
      const panel = PreviewLoadingPanel.create(createContext());
      panel.showError(errView, onRetry);
      panel.showLoading();

      panelMock.fireMessage({ type: 'retry' });
      expect(onRetry).not.toHaveBeenCalled();
    });
  });
});
