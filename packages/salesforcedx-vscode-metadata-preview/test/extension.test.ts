import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { activate, deactivate } from '../src/extension';
import { PreviewEngine } from '@salesforce/metadata-preview-core';

const previewMock = jest.fn();
const findPluginMock = jest.fn();
const markDirtyMock = jest.fn();
const deleteAllMock = jest.fn();

jest.mock('@salesforce/metadata-preview-core', () => ({
  PreviewEngine: jest.fn().mockImplementation(() => ({
    preview: previewMock,
    findPlugin: findPluginMock,
    markDirty: markDirtyMock,
    deleteAll: deleteAllMock
  }))
}));

// Stub @salesforce/core so `Org.create()` (called inside getSourceConnection)
// doesn't try to hit the filesystem during activate.
jest.mock('@salesforce/core', () => ({
  Org: { create: jest.fn(async () => ({ getConnection: () => ({}) })) }
}));

// Stub adapter constructors — their `new` calls inside activate() must not
// trigger ConfigFile filesystem I/O during tests.
jest.mock('../src/adapters/vscodePreviewStorage', () => ({
  VSCodePreviewStorage: jest.fn().mockImplementation(() => ({}))
}));
jest.mock('../src/adapters/vscodeProjectFiles', () => ({
  VSCodeProjectFiles: jest.fn().mockImplementation(() => ({}))
}));
jest.mock('../src/adapters/vscodeLogger', () => ({
  VSCodeLogger: jest.fn().mockImplementation(() => ({}))
}));
const setPanelMock = jest.fn();
jest.mock('../src/adapters/vscodeUIService', () => ({
  VSCodeUIService: jest.fn().mockImplementation(() => ({
    setPanel: setPanelMock,
    reportStage: jest.fn()
  }))
}));

// Mock the loading panel so activate() doesn't read the SVG / touch vscode
// webview APIs; each create() yields a fresh disposable stub with the
// error-render surface (`showError`) the failed path now drives.
const createdPanels: Array<{ dispose: jest.Mock; updateStage: jest.Mock; showError: jest.Mock }> = [];
const panelCreateMock = jest.fn(() => {
  const panel = { dispose: jest.fn(), updateStage: jest.fn(), showError: jest.fn() };
  createdPanels.push(panel);
  return panel;
});
jest.mock('../src/webview/previewLoadingPanel', () => ({
  PreviewLoadingPanel: { create: (...args: unknown[]) => panelCreateMock(...(args as [])) }
}));

const createContext = () =>
  ({
    subscriptions: []
  }) as any;

describe('extension', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    createdPanels.length = 0;
    findPluginMock.mockReturnValue(undefined);
    previewMock.mockResolvedValue({ status: 'no-plugin' });
    markDirtyMock.mockResolvedValue(undefined);
    deleteAllMock.mockResolvedValue(undefined);
    (vscode.commands.executeCommand as jest.Mock).mockResolvedValue(undefined);
    (vscode.window.onDidChangeActiveTextEditor as jest.Mock).mockImplementation(() => ({
      dispose: jest.fn()
    }));
  });

  it('creates an output channel and constructs PreviewEngine on activate', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;

    const ctx = createContext();
    activate(ctx);

    expect(vscode.window.createOutputChannel).toHaveBeenCalledWith('Metadata Preview');
    expect(PreviewEngine).toHaveBeenCalledTimes(1);
  });

  it('updates the editor-button context key to true when a plugin matches the active file', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };
    findPluginMock.mockReturnValue({ metadata: { id: 'apex' } });

    activate(createContext());

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'sf.metadata.previewSupported', true);
  });

  it('sets context key to false when there is no active editor', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;

    activate(createContext());

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'sf.metadata.previewSupported', false);
  });

  it('registers a workspace file watcher when a workspace folder is open', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];

    activate(createContext());

    expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalled();
    expect(watcher.onDidChange).toHaveBeenCalled();
    expect(watcher.onDidCreate).toHaveBeenCalled();
    expect(watcher.onDidDelete).toHaveBeenCalled();
  });

  it('skips the watcher when no workspace folder is open', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;

    activate(createContext());

    expect(vscode.workspace.createFileSystemWatcher).not.toHaveBeenCalled();
  });

  it('disposes the output channel on deactivate', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;

    activate(createContext());
    deactivate();

    expect(channel.dispose).toHaveBeenCalledTimes(1);
  });

  it('preview command opens simpleBrowser when engine returns a frontdoor URL', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValue({
      status: 'ok',
      frontdoorUrl: 'https://x.salesforce.com/secur/frontdoor.jsp'
    });

    activate(createContext());
    await registered?.();

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls' });
    // The loading panel opens and is wired into the UI service BEFORE preview runs.
    expect(panelCreateMock).toHaveBeenCalledTimes(1);
    const createOrder = panelCreateMock.mock.invocationCallOrder[0];
    const previewOrder = previewMock.mock.invocationCallOrder[0];
    expect(createOrder).toBeLessThan(previewOrder);
    expect(setPanelMock).toHaveBeenCalledWith(createdPanels[0]);
    // On success the panel disposes, then Simple Browser opens the org.
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://x.salesforce.com/secur/frontdoor.jsp'
    );
  });

  it('preview command does not open simpleBrowser when engine returns no-plugin', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValue({ status: 'no-plugin' });

    activate(createContext());
    await registered?.();

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls' });
    // The panel disposes so it never hangs; the toast path surfaces the message.
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    // simpleBrowser.show must NOT be called for non-ok results.
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('simpleBrowser.show', expect.anything());
  });

  it('preview command swaps the panel to the error state (not dispose) when engine returns failed', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValue({
      status: 'failed',
      reason: 'Preview is temporarily unavailable',
      code: 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE',
      retryable: true
    });

    activate(createContext());
    await registered?.();

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls' });
    // The panel is NOT disposed on failure — it swaps in place to the error state.
    expect(createdPanels[0].dispose).not.toHaveBeenCalled();
    expect(createdPanels[0].showError).toHaveBeenCalledTimes(1);
    // showError receives the mapped view (title from code, verbatim reason,
    // retry flag) and a retry callback.
    const [view, onRetry] = createdPanels[0].showError.mock.calls[0];
    expect(view).toEqual({
      title: 'Server Time-out! Failed to load Preview Org.',
      message: 'Preview is temporarily unavailable',
      showRetry: true,
      detail: undefined
    });
    expect(typeof onRetry).toBe('function');
    // No hand-off to Simple Browser on failure.
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('simpleBrowser.show', expect.anything());
  });

  it('resets isExecuting after a failed preview so a subsequent invocation proceeds', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValue({ status: 'failed', reason: 'boom' });

    activate(createContext());
    // First invocation fails and keeps the panel open — but must not wedge the
    // command: the second invocation runs the pipeline again (not the "already
    // in progress" early-return).
    await registered?.();
    await registered?.();

    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith('Preview is already in progress');
    // The prior error panel is disposed when the fresh invocation clears the UI
    // service ref and opens a new panel.
    expect(createdPanels[0].dispose).toHaveBeenCalled();
  });

  it('retry callback re-runs the preview: on ok it disposes the panel and opens Simple Browser', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

    activate(createContext());
    await registered?.();

    // Grab the retry callback handed to the (retained) error panel.
    const onRetry = createdPanels[0].showError.mock.calls[0][1] as () => void;

    // The retry succeeds this time.
    previewMock.mockResolvedValueOnce({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });
    onRetry();
    // Let the async retry body settle.
    await Promise.resolve();
    await Promise.resolve();

    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(previewMock).toHaveBeenLastCalledWith({ filePath: '/workspace/x.cls' });
    // On retry success the SAME panel disposes and Simple Browser opens.
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('simpleBrowser.show', 'https://x/secur/frontdoor.jsp');
    // No second panel was created — retry reuses the existing one.
    expect(panelCreateMock).toHaveBeenCalledTimes(1);
  });

  it('retry that succeeds but whose Simple Browser hand-off rejects surfaces the failure and does not wedge', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

    activate(createContext());
    await registered?.();

    const onRetry = createdPanels[0].showError.mock.calls[0][1] as () => void;

    // The retry pipeline succeeds, but opening Simple Browser rejects AFTER the
    // panel was disposed. Because onRetry runs in a void IIFE, this rejection
    // would float unobserved without the catch: the panel is gone and the user
    // would get nothing. Assert it is logged + toasted, and isExecuting resets.
    previewMock.mockResolvedValueOnce({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });
    (vscode.commands.executeCommand as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd === 'simpleBrowser.show') {
        return Promise.reject(new Error('handoff blew up'));
      }
      return Promise.resolve(undefined);
    });

    onRetry();
    // Deterministically flush the void-invoked retry body (preview →
    // handleResult → rejecting hand-off → catch → finally) rather than counting
    // microtask hops, which is brittle to an added await in the chain.
    await new Promise(resolve => setTimeout(resolve, 0));

    // The failure was surfaced, not swallowed.
    expect(channel.appendLine).toHaveBeenCalledWith(expect.stringContaining('handoff blew up'));
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('Preview could not be opened. Please try again.');
    // The panel was still disposed by the ok branch before the hand-off threw.
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);

    // isExecuting must have reset (the toast is fire-and-forget, not awaited, so
    // it can't hold the flag): a fresh command invocation proceeds rather than
    // hitting the "already in progress" early-return.
    (vscode.window.showInformationMessage as jest.Mock).mockClear();
    previewMock.mockResolvedValueOnce({ status: 'no-plugin' });
    await registered?.();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith('Preview is already in progress');
  });

  it('retry callback on a repeated failure re-shows the error on the SAME panel (no new panel)', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

    activate(createContext());
    await registered?.();

    const onRetry = createdPanels[0].showError.mock.calls[0][1] as () => void;

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'still boom', retryable: true });
    onRetry();
    await Promise.resolve();
    await Promise.resolve();

    expect(previewMock).toHaveBeenCalledTimes(2);
    // The panel is re-shown (second showError) on the SAME panel; never disposed.
    expect(createdPanels[0].showError).toHaveBeenCalledTimes(2);
    expect(createdPanels[0].dispose).not.toHaveBeenCalled();
    expect(panelCreateMock).toHaveBeenCalledTimes(1);
  });

  it('retry callback is a no-op while a preview is already executing (reentrancy guard)', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    // Hold the FIRST preview open so isExecuting is still true when we fire retry.
    let resolveFirst: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveFirst = res)));
    // Capture the onRetry the command wires BEFORE the pipeline resolves.
    let capturedRetry: (() => void) | undefined;
    createdPanels.length = 0;
    panelCreateMock.mockImplementationOnce(() => {
      const panel = { dispose: jest.fn(), updateStage: jest.fn(), showError: jest.fn() };
      createdPanels.push(panel);
      return panel;
    });

    activate(createContext());
    const inflight = registered?.();
    await Promise.resolve();

    // The command is mid-flight (isExecuting true). We can't get onRetry from the
    // panel yet (showError only fires on failure), so exercise the guard directly
    // by firing a second command invocation — it must early-return.
    await registered?.();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Preview is already in progress');
    // The second invocation did NOT start a second pipeline run.
    expect(previewMock).toHaveBeenCalledTimes(1);

    // Let the first invocation finish so the test doesn't leak a pending promise.
    resolveFirst?.({ status: 'failed', reason: 'boom', retryable: true });
    await inflight;
    // After it settles, a retry now runs (guard released).
    capturedRetry = createdPanels[0].showError.mock.calls[0][1] as () => void;
    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'again', retryable: true });
    capturedRetry();
    await Promise.resolve();
    await Promise.resolve();
    expect(previewMock).toHaveBeenCalledTimes(2);
  });

  it('preview command disposes the prior panel and clears the panel ref on concurrent preview', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });

    activate(createContext());

    // Two sequential previews each open then dispose their own panel; clearing
    // the UI service's panel ref (setPanel(undefined)) keeps panels from leaking.
    await registered?.();
    await registered?.();

    expect(panelCreateMock).toHaveBeenCalledTimes(2);
    expect(createdPanels[0].dispose).toHaveBeenCalled();
    expect(createdPanels[1].dispose).toHaveBeenCalled();
    expect(setPanelMock).toHaveBeenCalledWith(undefined);
  });

  it('disposes the panel exactly once and clears the ref even if the success hand-off throws', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });
    // simpleBrowser.show rejects AFTER the success branch already disposed + nulled
    // the panel. The defensive dispose in `finally` must not double-dispose, and
    // setPanel(undefined) must still run — no infinite spinner can leak.
    (vscode.commands.executeCommand as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd === 'simpleBrowser.show') {
        return Promise.reject(new Error('handoff blew up'));
      }
      return Promise.resolve(undefined);
    });

    activate(createContext());

    await expect(registered?.()).rejects.toThrow('handoff blew up');

    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(setPanelMock).toHaveBeenLastCalledWith(undefined);
  });

  it('preview command shows error when no file is selected', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;

    let registered: ((uri?: vscode.Uri) => Promise<void>) | undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((_: string, handler: any) => {
      registered = handler;
      return { dispose: jest.fn() };
    });

    activate(createContext());
    await registered?.();

    expect(previewMock).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('No file selected for preview');
  });

  it('projectId is sha256 hex of workspace root path', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/path/to/project' } }];
    (vscode.window as any).activeTextEditor = undefined;

    activate(createContext());

    const expectedProjectId = createHash('sha256').update('/path/to/project').digest('hex');
    expect(PreviewEngine).toHaveBeenCalledWith(expect.objectContaining({ projectId: expectedProjectId }));
  });

  it('projectId is undefined when no workspace folder', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;

    activate(createContext());

    expect(PreviewEngine).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined }));
  });
});
