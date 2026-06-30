import { join } from 'node:path';
import * as vscode from 'vscode';
import { PreviewLoadingPanel } from '../../src/webview/previewLoadingPanel';

// The package root holds media/preview-loading.svg; stub extensionPath to it so
// the panel's runtime readFileSync resolves the real asset.
const PACKAGE_ROOT = join(__dirname, '..', '..');

// The panel mock captures the webview's onDidReceiveMessage handler so a test
// can simulate the inline script's `{type:'ready'}` handshake, and exposes a
// `fireReady()` helper to do so.
const createPanelMock = () => {
  let messageHandler: ((msg: unknown) => void) | undefined;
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
    dispose: jest.fn(),
    fireReady: () => messageHandler?.({ type: 'ready' })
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
    expect(html).toContain('Agentforce is creating your Preview');
    expect(html).toContain('id="stage-label"');
    expect(html).toContain('id="stepper"');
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
});
