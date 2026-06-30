import { join } from 'node:path';
import * as vscode from 'vscode';
import { PreviewLoadingPanel } from '../../src/webview/previewLoadingPanel';

// The package root holds media/preview-loading.svg; stub extensionPath to it so
// the panel's runtime readFileSync resolves the real asset.
const PACKAGE_ROOT = join(__dirname, '..', '..');

const createPanelMock = () => ({
  webview: { html: '', postMessage: jest.fn(async () => true) },
  dispose: jest.fn()
});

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
      'Agentforce Preview',
      vscode.ViewColumn.One,
      { enableScripts: true, localResourceRoots: [] }
    );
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

  it('updateStage posts a stage message with index/total/label', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    panel.updateStage(2, 3, 'foo');

    expect(panelMock.webview.postMessage).toHaveBeenCalledWith({ type: 'stage', index: 2, total: 3, label: 'foo' });
  });

  it('re-renders with a fresh nonce and re-posts the current stage on theme change', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    const panel = PreviewLoadingPanel.create(createContext());
    const firstHtml = panelMock.webview.html as string;
    const firstNonce = firstHtml.match(/script-src 'nonce-([^']+)'/)?.[1];

    panel.updateStage(1, 2, 'org');
    (panelMock.webview.postMessage as jest.Mock).mockClear();

    // Fire the registered theme-change handler.
    themeHandlers.forEach(h => h());

    const secondHtml = panelMock.webview.html as string;
    const secondNonce = secondHtml.match(/script-src 'nonce-([^']+)'/)?.[1];
    expect(secondNonce).toBeTruthy();
    expect(secondNonce).not.toBe(firstNonce);
    // The current stage is replayed after the re-render.
    expect(panelMock.webview.postMessage).toHaveBeenCalledWith({ type: 'stage', index: 1, total: 2, label: 'org' });
  });

  it('does not re-post on theme change when no stage has been reported yet', () => {
    const panelMock = createPanelMock();
    (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panelMock);

    PreviewLoadingPanel.create(createContext());
    (panelMock.webview.postMessage as jest.Mock).mockClear();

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
