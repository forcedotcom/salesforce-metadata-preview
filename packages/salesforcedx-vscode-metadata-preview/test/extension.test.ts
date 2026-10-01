import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { activate, deactivate } from '../src/extension';
import { getPackageDirectories } from '../src/adapters/vscodeProjectFiles';
import { PreviewEngine } from '@salesforce/metadata-preview-core';

const previewMock = jest.fn();
const findPluginMock = jest.fn();
const markDirtyMock = jest.fn();
const deleteAllMock = jest.fn();
const hasValidPreviewOrgMock = jest.fn();

jest.mock('@salesforce/metadata-preview-core', () => ({
  PreviewEngine: jest.fn().mockImplementation(() => ({
    preview: previewMock,
    findPlugin: findPluginMock,
    markDirty: markDirtyMock,
    deleteAll: deleteAllMock,
    hasValidPreviewOrg: hasValidPreviewOrgMock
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
  VSCodeProjectFiles: jest.fn().mockImplementation(() => ({})),
  getPackageDirectories: jest.fn().mockReturnValue(['force-app/main/default'])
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
type MockPanel = {
  dispose: jest.Mock;
  updateStage: jest.Mock;
  showError: jest.Mock;
  showLoading: jest.Mock;
  onDidUserClose: jest.Mock;
  // Fire the captured user-close callback, simulating the user closing the tab.
  fireUserClose: () => void;
};
const createdPanels: MockPanel[] = [];
const panelCreateMock = jest.fn(() => {
  let closeHandler: (() => void) | undefined;
  const panel: MockPanel = {
    dispose: jest.fn(),
    updateStage: jest.fn(),
    showError: jest.fn(),
    showLoading: jest.fn(),
    onDidUserClose: jest.fn((cb: () => void) => {
      closeHandler = cb;
    }),
    fireUserClose: () => closeHandler?.()
  };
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

// The extension registers several commands (sf.metadata.preview,
// sf.metadata.preview.isSupported, sf.metadata.preview.hasValidOrg). Key captured
// handlers by command id so a test can drive each independently — capturing "the
// last registered handler" would otherwise return the wrong probe for a test.
const commandHandlers = new Map<string, (...args: any[]) => any>();
const getPreviewHandler = (): ((uri?: vscode.Uri) => Promise<any>) =>
  commandHandlers.get('sf.metadata.preview') as (uri?: vscode.Uri) => Promise<any>;
const getIsSupportedHandler = (): ((filePath: string) => boolean) =>
  commandHandlers.get('sf.metadata.preview.isSupported') as (filePath: string) => boolean;
const getHasValidOrgHandler = (): (() => Promise<{ hasValidOrg: boolean }>) =>
  commandHandlers.get('sf.metadata.preview.hasValidOrg') as () => Promise<{ hasValidOrg: boolean }>;

describe('extension', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    createdPanels.length = 0;
    commandHandlers.clear();
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((id: string, handler: any) => {
      commandHandlers.set(id, handler);
      return { dispose: jest.fn() };
    });
    findPluginMock.mockReturnValue(undefined);
    previewMock.mockResolvedValue({ status: 'no-plugin' });
    markDirtyMock.mockResolvedValue(undefined);
    deleteAllMock.mockResolvedValue({ count: 0 });
    hasValidPreviewOrgMock.mockResolvedValue(false);
    // clearAllMocks() wipes call records but not implementations; restore the
    // single-package default so a multi-package override in one test can't leak.
    (getPackageDirectories as jest.Mock).mockReturnValue(['force-app/main/default']);
    (vscode.commands.executeCommand as jest.Mock).mockResolvedValue(undefined);
    (vscode.window.onDidChangeActiveTextEditor as jest.Mock).mockImplementation(() => ({
      dispose: jest.fn()
    }));
    // Reset the "Fix with Vibes" setting to its default-off behavior for every
    // test: get(key, default) returns the caller-supplied default (false).
    // clearAllMocks() wipes call records but NOT a prior test's mockReturnValue,
    // so re-establish the default impl here to keep a per-test override from
    // leaking into the next test.
    (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({
      get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue)
    });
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
    // Assert the glob, not just that a watcher exists: a regression to a non-matching
    // pattern would still register a watcher but silently stop marking previews dirty.
    const patterns = (vscode.workspace.createFileSystemWatcher as jest.Mock).mock.calls.map(c => c[0].pattern);
    expect(patterns).toEqual(['force-app/main/default/**/*']);
  });

  it('registers one watcher per package directory in a multi-package project', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
    // A multi-package project declares three source roots; the watcher loop must
    // register one file-system watcher per directory (not just force-app).
    (getPackageDirectories as jest.Mock).mockReturnValue(['nimbus-core', 'nimbus-sales', 'nimbus-finance']);

    activate(createContext());

    expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledTimes(3);
    // Assert the actual glob each watcher was created with, not just the count: the
    // POSIX-separator normalization in getPackageDirectories exists to make these
    // patterns match on Windows, so a regression to the wrong glob must fail a test.
    const patterns = (vscode.workspace.createFileSystemWatcher as jest.Mock).mock.calls.map(c => c[0].pattern);
    expect(patterns).toEqual(['nimbus-core/**/*', 'nimbus-sales/**/*', 'nimbus-finance/**/*']);
  });

  it('watches the project root with **/* (not ./**/*) when a package dir is the root', () => {
    // A packageDirectories entry that resolves to the project root normalizes to '.',
    // and './**/*' matches nothing in VS Code's glob; the watcher must use '**/*' so
    // edits still mark previews dirty.
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
    (getPackageDirectories as jest.Mock).mockReturnValue(['.']);

    activate(createContext());

    const patterns = (vscode.workspace.createFileSystemWatcher as jest.Mock).mock.calls.map(c => c[0].pattern);
    expect(patterns).toEqual(['**/*']);
  });

  it('surfaces a visible warning when sfdx-project.json is present but unparseable', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
    // Present-but-unparseable config: getPackageDirectories invokes onUnparseableConfig
    // (3rd arg) with the stringified reason and falls back to the default dir.
    (getPackageDirectories as jest.Mock).mockImplementation(
      (_root: string, _warn?: (m: string) => void, onUnparseableConfig?: (reason: string) => void) => {
        onUnparseableConfig?.('SyntaxError: Unexpected token } in JSON at position 5');
        return ['force-app/main/default'];
      }
    );

    activate(createContext());

    // The toast names both the file and the reason, so the user needn't open the output
    // channel to tell a JSON syntax error from EACCES, etc.
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('sfdx-project.json'));
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('SyntaxError'));
  });

  it('does not show a warning on the normal (parseable) activation path', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];

    activate(createContext());

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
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

    previewMock.mockResolvedValue({
      status: 'ok',
      frontdoorUrl: 'https://x.salesforce.com/secur/frontdoor.jsp'
    });

    activate(createContext());
    await getPreviewHandler()();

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

    previewMock.mockResolvedValue({ status: 'no-plugin' });

    activate(createContext());
    await getPreviewHandler()();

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

    previewMock.mockResolvedValue({
      status: 'failed',
      reason: 'Preview is temporarily unavailable',
      code: 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE',
      retryable: true
    });

    activate(createContext());
    await getPreviewHandler()();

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
      detail: undefined,
      // A preview-org lifecycle failure is not agent-repairable — no button.
      showFixWithVibes: false
    });
    expect(typeof onRetry).toBe('function');
    // No hand-off to Simple Browser on failure.
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('simpleBrowser.show', expect.anything());
  });

  describe('Fix with Vibes callback wired into the error panel', () => {
    // Drive a failed preview so showError is called, then pull the onFixWithVibes
    // callback (the 3rd showError arg) the panel would invoke on a button click.
    // Returns the callback plus the output-channel mock so a test can assert the
    // AFV-failure diagnostic is logged.
    const runFailedAndGetFixCallback = async (): Promise<{
      onFixWithVibes: (text: string) => void;
      channel: { appendLine: jest.Mock };
    }> => {
      const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
      (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
      (vscode.workspace as any).workspaceFolders = undefined;
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/workspace/x.cls' } } };
      // Force the "Fix with Vibes" setting on: the callback is only wired (and the
      // button only shown) when the flag is enabled. The suite default is off.
      (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({ get: jest.fn(() => true) });
      previewMock.mockResolvedValue({
        status: 'failed',
        reason: 'Deployment failed. Preview will not be opened.',
        detail: ['MyClass.cls: Unexpected token (42:0)'],
        fixable: true
      });
      activate(createContext());
      await getPreviewHandler()();
      return { onFixWithVibes: createdPanels[0].showError.mock.calls[0][2] as (text: string) => void, channel };
    };

    it('invokes agentforce.populateComposer with the error text', async () => {
      const { onFixWithVibes } = await runFailedAndGetFixCallback();
      (vscode.commands.executeCommand as jest.Mock).mockClear();
      (vscode.commands.executeCommand as jest.Mock).mockResolvedValue(undefined);

      onFixWithVibes('deploy error log');
      await Promise.resolve();

      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('agentforce.populateComposer', {
        text: 'deploy error log'
      });
    });

    it('logs the real error and shows an info toast, without throwing, when AFV rejects', async () => {
      const { onFixWithVibes, channel } = await runFailedAndGetFixCallback();
      (vscode.commands.executeCommand as jest.Mock).mockImplementation((cmd: string) =>
        cmd === 'agentforce.populateComposer'
          ? Promise.reject(new Error('AFV internal boom'))
          : Promise.resolve(undefined)
      );
      (vscode.window.showInformationMessage as jest.Mock).mockClear();
      channel.appendLine.mockClear();

      expect(() => onFixWithVibes('deploy error log')).not.toThrow();
      // Let the async body settle (executeCommand rejection → catch → log + toast).
      await Promise.resolve();
      await Promise.resolve();

      // The real error is logged (diagnosable), not swallowed by a bare catch.
      expect(channel.appendLine).toHaveBeenCalledWith(expect.stringContaining('AFV internal boom'));
      // The most-likely-cause toast is still shown, wording unchanged.
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        'Agentforce Vibes is not available. Install and set it up to use "Fix with Vibes".'
      );
    });

    it('truncates error text longer than 100k chars with a [Truncated] marker', async () => {
      const { onFixWithVibes } = await runFailedAndGetFixCallback();
      (vscode.commands.executeCommand as jest.Mock).mockClear();
      (vscode.commands.executeCommand as jest.Mock).mockResolvedValue(undefined);

      const huge = 'x'.repeat(100001);
      onFixWithVibes(huge);
      await Promise.resolve();

      const [, arg] = (vscode.commands.executeCommand as jest.Mock).mock.calls.find(
        c => c[0] === 'agentforce.populateComposer'
      )!;
      expect(arg.text.length).toBe(100000 + '\n\n[Truncated]'.length);
      expect(arg.text.endsWith('\n\n[Truncated]')).toBe(true);
    });

    it('omits the callback and hides the button when the feature flag is off (the default)', async () => {
      const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
      (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
      (vscode.workspace as any).workspaceFolders = undefined;
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/workspace/x.cls' } } };
      // Same fixable deploy failure, but the setting stays at its default-off
      // value (the beforeEach resets getConfiguration to return the caller default).
      previewMock.mockResolvedValue({
        status: 'failed',
        reason: 'Deployment failed. Preview will not be opened.',
        detail: ['MyClass.cls: Unexpected token (42:0)'],
        fixable: true
      });

      activate(createContext());
      await getPreviewHandler()();

      const [view, , onFixWithVibes] = createdPanels[0].showError.mock.calls[0];
      // No callback is wired, so a button click has nothing to invoke...
      expect(onFixWithVibes).toBeUndefined();
      // ...and the mapped view hides the button even though the failure is fixable.
      expect(view.showFixWithVibes).toBe(false);
    });
  });

  it('resets isExecuting after a failed preview so a subsequent invocation proceeds', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    previewMock.mockResolvedValue({ status: 'failed', reason: 'boom' });

    activate(createContext());
    // First invocation fails and keeps the panel open — but must not wedge the
    // command: the second invocation runs the pipeline again (not the "already
    // in progress" early-return).
    await getPreviewHandler()();
    await getPreviewHandler()();

    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith('Preview is already in progress');
    // The prior error panel is disposed when the fresh invocation clears the UI
    // service ref and opens a new panel.
    expect(createdPanels[0].dispose).toHaveBeenCalled();
  });

  it('user closing the panel mid-preview clears the panel ref and does not wedge the next invocation', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    // Hold the first preview open so the panel is live when the user closes it.
    let resolveFirst: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveFirst = res)));

    activate(createContext());
    const inflight = getPreviewHandler()();
    await Promise.resolve();

    // The host wired an onDidUserClose callback on the live panel.
    expect(createdPanels[0].onDidUserClose).toHaveBeenCalledTimes(1);
    // The user closes the tab while the pipeline is still running.
    createdPanels[0].fireUserClose();
    // The owning reference is cleared (uiService.setPanel(undefined)).
    expect(setPanelMock).toHaveBeenLastCalledWith(undefined);

    // The pipeline eventually settles (failed); the finally must NOT re-dispose
    // the already-closed panel (retained was set by the close handler).
    resolveFirst?.({ status: 'failed', reason: 'boom' });
    await inflight;
    expect(createdPanels[0].dispose).not.toHaveBeenCalled();

    // A fresh invocation is not wedged — it opens a new panel and runs.
    previewMock.mockResolvedValueOnce({ status: 'no-plugin' });
    await getPreviewHandler()();
    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(createdPanels).toHaveLength(2);
  });

  it('retry callback re-runs the preview: on ok it disposes the panel and opens Simple Browser', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

    activate(createContext());
    await getPreviewHandler()();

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
    // Retry swaps the panel out of the error state back to the loading stepper
    // before the re-run; otherwise the error screen stays frozen the whole time.
    expect(createdPanels[0].showLoading).toHaveBeenCalledTimes(1);
    // On retry success the SAME panel disposes and Simple Browser opens.
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('simpleBrowser.show', 'https://x/secur/frontdoor.jsp');
    // No second panel was created — retry reuses the existing one.
    expect(panelCreateMock).toHaveBeenCalledTimes(1);
  });

  it('retry swaps to the loading stepper BEFORE the awaited re-run resolves (ordering, not just call count)', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    // First run fails so the error panel and its onRetry are wired.
    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });
    activate(createContext());
    await getPreviewHandler()();
    const onRetry = createdPanels[0].showError.mock.calls[0][1] as () => void;

    // Hold the RETRY's re-run unresolved so we can observe ordering: the swap
    // must fire while engine.preview() is still pending. If showLoading were
    // moved AFTER the awaited re-run (the frozen-error regression this fix
    // targets), it would NOT yet have been called at this checkpoint. The
    // plain call-count assertion above cannot catch that, this one can.
    let resolveRetry: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveRetry = res)));

    onRetry();

    // The re-run has started (preview called a 2nd time) but not resolved, yet
    // the panel has ALREADY been swapped back to the loading stepper.
    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(createdPanels[0].showLoading).toHaveBeenCalledTimes(1);
    expect(createdPanels[0].dispose).not.toHaveBeenCalled();

    // Settle the retry so no pending promise leaks into the next test.
    resolveRetry?.({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });
    await Promise.resolve();
    await Promise.resolve();
  });

  it('retry that succeeds but whose Simple Browser hand-off rejects surfaces the failure and does not wedge', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

    activate(createContext());
    await getPreviewHandler()();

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
    await getPreviewHandler()();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith('Preview is already in progress');
  });

  it('retry callback on a repeated failure re-shows the error on the SAME panel (no new panel)', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

    activate(createContext());
    await getPreviewHandler()();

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

    // Hold the FIRST preview open so isExecuting is still true when we fire retry.
    let resolveFirst: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveFirst = res)));
    // Capture the onRetry the command wires BEFORE the pipeline resolves.
    let capturedRetry: (() => void) | undefined;
    createdPanels.length = 0;
    panelCreateMock.mockImplementationOnce(() => {
      const panel: MockPanel = {
        dispose: jest.fn(),
        updateStage: jest.fn(),
        showError: jest.fn(),
        showLoading: jest.fn(),
        onDidUserClose: jest.fn(),
        fireUserClose: () => undefined
      };
      createdPanels.push(panel);
      return panel;
    });

    activate(createContext());
    const inflight = getPreviewHandler()();
    await Promise.resolve();

    // The command is mid-flight (isExecuting true). We can't get onRetry from the
    // panel yet (showError only fires on failure), so exercise the guard directly
    // by firing a second command invocation — it must early-return.
    await getPreviewHandler()();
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

    previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });

    activate(createContext());

    // Two sequential previews each open then dispose their own panel; clearing
    // the UI service's panel ref (setPanel(undefined)) keeps panels from leaking.
    await getPreviewHandler()();
    await getPreviewHandler()();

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

    await expect(getPreviewHandler()()).rejects.toThrow('handoff blew up');

    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(setPanelMock).toHaveBeenLastCalledWith(undefined);
  });

  it('with no file selected, invokes engine.preview({}) (home page) and opens Simple Browser on ok — no error toast', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;

    previewMock.mockResolvedValue({
      status: 'ok',
      frontdoorUrl: 'https://x.salesforce.com/secur/frontdoor.jsp?retURL=/lightning/page/home'
    });

    activate(createContext());
    const result = await getPreviewHandler()();

    // The no-file branch now runs a real (home-page) preview with NO filePath.
    expect(previewMock).toHaveBeenCalledWith({ filePath: undefined });
    // It is NOT an error anymore.
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalledWith('No file selected for preview');
    // The loading panel opens for the home preview just like a file preview.
    expect(panelCreateMock).toHaveBeenCalledTimes(1);
    expect(setPanelMock).toHaveBeenCalledWith(createdPanels[0]);
    // On ok it disposes and hands off to Simple Browser.
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://x.salesforce.com/secur/frontdoor.jsp?retURL=/lightning/page/home'
    );
    // The home-page branch returns its PreviewResult.
    expect(result).toEqual({
      status: 'ok',
      frontdoorUrl: 'https://x.salesforce.com/secur/frontdoor.jsp?retURL=/lightning/page/home'
    });
  });

  it('preview command resolves to the ok PreviewResult while still opening Simple Browser', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });

    activate(createContext());
    const result = await getPreviewHandler()();

    expect(result).toEqual({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });
    // Side effect unchanged (guards the additive/non-breaking requirement).
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('simpleBrowser.show', 'https://x/secur/frontdoor.jsp');
  });

  it('preview command resolves to the no-plugin PreviewResult and still disposes the panel', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    previewMock.mockResolvedValue({ status: 'no-plugin' });

    activate(createContext());
    const result = await getPreviewHandler()();

    expect(result).toEqual({ status: 'no-plugin' });
    expect(createdPanels[0].dispose).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('simpleBrowser.show', expect.anything());
  });

  it('preview command resolves to the failed PreviewResult and still swaps to the error panel', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    const failed = { status: 'failed', reason: 'boom', code: 'X', retryable: true };
    previewMock.mockResolvedValue(failed);

    activate(createContext());
    const result = await getPreviewHandler()();

    expect(result).toEqual(failed);
    expect(createdPanels[0].showError).toHaveBeenCalledTimes(1);
    expect(createdPanels[0].dispose).not.toHaveBeenCalled();
  });

  it('preview command resolves to undefined only on the isExecuting early-return', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = {
      document: { uri: { fsPath: '/workspace/x.cls' } }
    };

    // Hold the first preview open so the second invocation hits the guard.
    let resolveFirst: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveFirst = res)));

    activate(createContext());
    const inflight = getPreviewHandler()();
    await Promise.resolve();

    const guarded = await getPreviewHandler()();
    expect(guarded).toBeUndefined();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Preview is already in progress');

    resolveFirst?.({ status: 'no-plugin' });
    await inflight;
  });

  it('isSupported returns true for a path a plugin matches', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    findPluginMock.mockReturnValue({ metadata: { id: 'salesforce.flexipage' } });

    activate(createContext());
    const isSupported = getIsSupportedHandler();

    expect(isSupported('/x/foo.flexipage-meta.xml')).toBe(true);
    expect(findPluginMock).toHaveBeenCalledWith('/x/foo.flexipage-meta.xml');
  });

  it('isSupported returns false for a path no plugin matches', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    findPluginMock.mockReturnValue(undefined);

    activate(createContext());
    const isSupported = getIsSupportedHandler();

    expect(isSupported('/x/README.md')).toBe(false);
  });

  it('isSupported returns false for an empty / non-string path without probing findPlugin', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    findPluginMock.mockReturnValue({ metadata: { id: 'x' } });

    activate(createContext());
    const isSupported = getIsSupportedHandler();

    // The defensive guard short-circuits before touching the glob matcher.
    expect(isSupported('')).toBe(false);
    expect(isSupported(undefined as any)).toBe(false);
    expect(findPluginMock).not.toHaveBeenCalled();
    // A bad call site leaves a breadcrumb rather than failing silently.
    expect(channel.appendLine).toHaveBeenCalledWith(expect.stringContaining('non-usable path argument'));
  });

  it('hasValidOrg returns { hasValidOrg } from engine.hasValidPreviewOrg', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    hasValidPreviewOrgMock.mockResolvedValue(true);

    activate(createContext());
    const hasValidOrg = getHasValidOrgHandler();

    await expect(hasValidOrg()).resolves.toEqual({ hasValidOrg: true });
    expect(hasValidPreviewOrgMock).toHaveBeenCalled();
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
