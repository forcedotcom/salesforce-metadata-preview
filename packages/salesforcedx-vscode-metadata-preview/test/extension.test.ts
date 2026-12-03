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
  getPackageDirectories: jest.fn().mockReturnValue(['force-app/main/default']),
  getProjectRoot: jest.fn(() => '/workspace')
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

// The Agentforce Vibes client is mocked at its module boundary: its own policy
// (probe, retries, conversation reuse) is covered in agentforceVibes/*.test.ts,
// and here we only need to drive and observe the hand-off from the extension.
const handOffMock = jest.fn();
const resetConversationMock = jest.fn();
const getAfvAvailabilityMock = jest.fn((..._args: unknown[]) => 'usable');
jest.mock('../src/agentforceVibes/vibesFixClient', () => ({
  VibesFixClient: jest.fn().mockImplementation(() => ({
    handOff: handOffMock,
    resetConversation: resetConversationMock
  })),
  getAfvVersion: jest.fn(() => '4.40.0'),
  getAfvAvailability: (...args: unknown[]) => getAfvAvailabilityMock(...args),
  TOO_OLD_MESSAGE: 'Agentforce Vibes needs to be updated to use Fix with Vibes. Update it to version 4.39.1 or later.'
}));

// Mock the loading panel so activate() doesn't read the SVG / touch vscode
// webview APIs; each create() yields a fresh disposable stub with the
// error-render surface (`showError`) the failed path now drives.
type MockPanel = {
  dispose: jest.Mock;
  updateStage: jest.Mock;
  showError: jest.Mock;
  showLoading: jest.Mock;
  updateErrorView: jest.Mock;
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
    updateErrorView: jest.fn(),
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

const DELIVERED = { delivered: true, conversationId: 'conv-1', isContinuation: false, freshRetry: false, attempts: 1 };

const createContext = () =>
  ({
    subscriptions: []
  }) as any;

// The extension registers several commands (sf.metadata.preview,
// sf.metadata.preview.isSupported, sf.metadata.preview.hasValidOrg). Key captured
// handlers by command id so a test can drive each independently — capturing "the
// last registered handler" would otherwise return the wrong probe for a test.
const commandHandlers = new Map<string, (...args: any[]) => any>();
const getPreviewHandler = (): ((uri?: vscode.Uri, invocation?: unknown) => Promise<any>) =>
  commandHandlers.get('sf.metadata.preview') as (uri?: vscode.Uri, invocation?: unknown) => Promise<any>;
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
    handOffMock.mockReset();
    handOffMock.mockResolvedValue(DELIVERED);
    getAfvAvailabilityMock.mockReset();
    getAfvAvailabilityMock.mockReturnValue('usable');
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

  it('ignores watcher events under .seed-plan/ but marks dirty for other files', () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];

    activate(createContext());
    markDirtyMock.mockClear();
    const onChange = watcher.onDidChange.mock.calls[0][0];
    onChange({ fsPath: '/workspace/.seed-plan/Account.json' });
    expect(markDirtyMock).not.toHaveBeenCalled();
    onChange({ fsPath: '/workspace/force-app/main/default/classes/A.cls' });
    expect(markDirtyMock).toHaveBeenCalledTimes(1);
    onChange({ fsPath: '/workspace/force-app/main/default/staticresources/.seed-plan/x' });
    expect(markDirtyMock).toHaveBeenCalledTimes(2);
    onChange({ fsPath: '/workspace-other/.seed-plan/x' });
    expect(markDirtyMock).toHaveBeenCalledTimes(3);
  });

  it('ignores create and delete events under .seed-plan/ (no markDirty, no deleteAll)', async () => {
    const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];

    activate(createContext());
    markDirtyMock.mockClear();
    deleteAllMock.mockClear();
    const onCreate = watcher.onDidCreate.mock.calls[0][0];
    const onDelete = watcher.onDidDelete.mock.calls[0][0];

    onCreate({ fsPath: '/workspace/.seed-plan/Account.json' });
    onDelete({ fsPath: '/workspace/.seed-plan/Account.json' });
    await new Promise(r => setImmediate(r));
    expect(markDirtyMock).not.toHaveBeenCalled();
    expect(deleteAllMock).not.toHaveBeenCalled();

    onCreate({ fsPath: '/workspace/force-app/main/default/classes/A.cls' });
    expect(markDirtyMock).toHaveBeenCalledTimes(1);
    onDelete({ fsPath: '/workspace/force-app/main/default/classes/A.cls' });
    await new Promise(r => setImmediate(r));
    expect(deleteAllMock).toHaveBeenCalledTimes(1);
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

  describe('seedDataEnabled setting', () => {
    const setup = (): void => {
      (vscode.window.createOutputChannel as jest.Mock).mockReturnValue({
        appendLine: jest.fn(),
        show: jest.fn(),
        dispose: jest.fn()
      });
      (vscode.workspace as any).workspaceFolders = undefined;
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/workspace/x.cls' } } };
    };

    it('passes seedData: { enabled: false } to the first run and the retry when the setting is false', async () => {
      setup();
      (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({
        get: jest.fn((key: string, defaultValue?: unknown) => (key === 'seedDataEnabled' ? false : defaultValue))
      });
      previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', retryable: true });

      activate(createContext());
      await getPreviewHandler()();
      expect(previewMock).toHaveBeenLastCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: false } });

      previewMock.mockResolvedValueOnce({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' });
      (createdPanels[0].showError.mock.calls[0][1] as () => void)();
      await Promise.resolve();
      await Promise.resolve();
      expect(previewMock).toHaveBeenCalledTimes(2);
      expect(previewMock).toHaveBeenLastCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: false } });
    });

    it('passes seedData: { enabled: true } when the setting is unset', async () => {
      setup();
      previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x.salesforce.com/secur/frontdoor.jsp' });

      activate(createContext());
      await getPreviewHandler()();

      expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: true } });
    });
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

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: true } });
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

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: true } });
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

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: true } });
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

  describe('Fix with Vibes', () => {
    const FIXABLE = {
      status: 'failed',
      reason: 'Deployment failed. Preview will not be opened.',
      detail: ['MyClass (ApexClass) - Unexpected token (42:7)'],
      fixable: true,
      sourceOrgId: '00D000000000001AAA'
    };
    const OK = { status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' };

    let watcherHandlers: { change: () => void; create: () => void; delete: () => void };
    let subscriptions: Array<{ dispose?: () => void }>;

    const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

    type Callbacks = {
      view: any;
      onRetry: () => void;
      onFix: (() => void) | undefined;
    };
    const callbacksOf = (panelIndex: number): Callbacks => {
      const [view, onRetry, onFix] = createdPanels[panelIndex].showError.mock.calls[0];
      return { view, onRetry, onFix };
    };
    const noticesOf = (panelIndex = 0): Array<{ fixState?: string; notice?: string }> =>
      createdPanels[panelIndex].updateErrorView.mock.calls.map(call => call[0]);

    /** Open a workspace, turn the flag on, run a preview that fails fixably, return the panel callbacks. */
    const startWithFixableFailure = async (flagOn = true, failure: object = FIXABLE): Promise<Callbacks> => {
      const channel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
      (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(channel);
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/workspace/x.cls' } } };
      (vscode.workspace.asRelativePath as jest.Mock).mockImplementation((p: string) => p.replace('/workspace/', ''));
      if (flagOn) {
        (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({ get: jest.fn(() => true) });
      }
      const watcher = { onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn(), dispose: jest.fn() };
      (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
      previewMock.mockResolvedValue(failure);

      subscriptions = [];
      activate({ subscriptions } as any);
      watcherHandlers = {
        change: watcher.onDidChange.mock.calls[0][0],
        create: watcher.onDidCreate.mock.calls[0][0],
        delete: watcher.onDidDelete.mock.calls[0][0]
      };
      await getPreviewHandler()();
      return callbacksOf(0);
    };

    /** Click Fix with Vibes and let the hand-off settle. */
    const clickFix = async (callbacks: Callbacks): Promise<void> => {
      callbacks.onFix!();
      await flush();
    };

    describe('wiring', () => {
      it('wires the fix callback for a fixable failure when the flag is on, with no retry button', async () => {
        const { view, onFix } = await startWithFixableFailure();

        expect(typeof onFix).toBe('function');
        expect(view).toMatchObject({ showFixWithVibes: true, showRetry: false });
      });

      it('omits the callback and hides the button when the feature flag is off (the default)', async () => {
        const { view, onFix } = await startWithFixableFailure(false);

        expect(onFix).toBeUndefined();
        expect(view.showFixWithVibes).toBe(false);
      });

      it('removes the button when Agentforce Vibes is not installed', async () => {
        getAfvAvailabilityMock.mockReturnValue('not-installed');
        const { view, onFix } = await startWithFixableFailure();

        expect(onFix).toBeUndefined();
        expect(view.showFixWithVibes).toBe(false);
        expect(view.fixState).toBeUndefined();
        expect(view.notice).toBeUndefined();
      });

      it('shows the button disabled, with update instructions, when Agentforce Vibes is too old', async () => {
        getAfvAvailabilityMock.mockReturnValue('too-old');
        const { view } = await startWithFixableFailure();

        expect(view).toMatchObject({ showFixWithVibes: true, fixState: 'unavailable' });
        expect(view.notice).toContain('Update it to version 4.39.1 or later');
      });

      it('leaves the button clickable and without a notice when Agentforce Vibes is installed and recent', async () => {
        const { view } = await startWithFixableFailure();

        expect(view.showFixWithVibes).toBe(true);
        expect(view.fixState).toBeUndefined();
        expect(view.notice).toBeUndefined();
      });

      it('does not even look for Agentforce Vibes when the button is not offered', async () => {
        await startWithFixableFailure(false);

        expect(getAfvAvailabilityMock).not.toHaveBeenCalled();
      });

      it('omits the callback for a failure that is not fixable even with the flag on', async () => {
        (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({ get: jest.fn(() => true) });
        (vscode.workspace as any).workspaceFolders = undefined;
        (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/workspace/x.cls' } } };
        previewMock.mockResolvedValue({
          status: 'failed',
          reason: 'expired',
          code: 'PREVIEW_ORG_EXPIRED',
          detail: ['d']
        });

        activate(createContext());
        await getPreviewHandler()();

        expect(callbacksOf(0).onFix).toBeUndefined();
      });
    });

    describe('the hand-off', () => {
      it('hands the constant prompt and a facts-only context to the client, scoped to the source org', async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);

        expect(handOffMock).toHaveBeenCalledTimes(1);
        const [request, sourceOrgId] = handOffMock.mock.calls[0];
        expect(sourceOrgId).toBe('00D000000000001AAA');
        expect(request.prompt).toContain('Metadata Preview');
        // The agent is asked to re-run the preview itself, through AFV's own tool.
        expect(request.prompt).toContain('previewOrg');
        // The component errors, straight from the failure's `detail` lines.
        expect(request.context).toContain('1. MyClass (ApexClass) - Unexpected token (42:7)');
        expect(request.context).not.toContain('/workspace/');
        // The previewed file, labeled as previewOrg's file_path.
        expect(request.context).toContain('Previewed file (the file_path for previewOrg): x.cls');
        // The specifics are NOT in the visible prompt.
        expect(request.prompt).not.toContain('MyClass');
      });

      it('shows "sending", then "handed off" once the hand-off is delivered', async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);

        const updates = noticesOf();
        expect(updates[0]).toEqual({ fixState: 'sending', notice: expect.stringContaining('Sending') });
        expect(updates[1]).toEqual({
          fixState: 'handedOff',
          notice: expect.stringContaining('Sent to Agentforce Vibes')
        });
      });

      it("goes back to idle with the client's message when the hand-off fails", async () => {
        handOffMock.mockResolvedValue({
          delivered: false,
          reason: 'not-installed',
          userMessage: 'Agentforce Vibes is not installed.',
          isContinuation: false,
          freshRetry: false,
          attempts: 1
        });
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);

        expect(noticesOf()[1]).toEqual({ fixState: 'idle', notice: 'Agentforce Vibes is not installed.' });
      });

      it('disables the button, as the pre-click check does, when Agentforce Vibes turns out to be too old at click time', async () => {
        handOffMock.mockResolvedValue({
          delivered: false,
          reason: 'too-old',
          userMessage: 'Agentforce Vibes needs to be updated.',
          isContinuation: false,
          freshRetry: false,
          attempts: 1
        });
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);

        expect(noticesOf()[1]).toEqual({ fixState: 'unavailable', notice: 'Agentforce Vibes needs to be updated.' });
      });

      it('never leaves the button stuck: an unexpected throw goes back to idle with a generic notice', async () => {
        handOffMock.mockRejectedValue(new Error('client blew up'));
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);

        expect(noticesOf()[1]).toEqual({ fixState: 'idle', notice: expect.stringContaining('unexpected problem') });
      });

      it('does not re-run the preview by itself, however the files change afterwards', async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);
        previewMock.mockClear();

        watcherHandlers.change();
        watcherHandlers.create();
        watcherHandlers.delete();
        await flush();

        expect(previewMock).not.toHaveBeenCalled();
      });
    });

    describe('after the hand-off', () => {
      it('the user previewing again replaces the panel; on success it opens the preview and forgets the conversation', async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);
        previewMock.mockClear();
        previewMock.mockResolvedValue(OK);

        await getPreviewHandler()();

        expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: true } });
        expect(createdPanels[0].dispose).toHaveBeenCalled();
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith('simpleBrowser.show', OK.frontdoorUrl);
        expect(resetConversationMock).toHaveBeenCalledTimes(1);
      });

      it('previewing again and failing fixably shows a fresh error screen and does NOT hand off by itself', async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);
        handOffMock.mockClear();

        await getPreviewHandler()();

        expect(createdPanels).toHaveLength(2);
        expect(handOffMock).not.toHaveBeenCalled();
        // The conversation is kept, so the next click continues it.
        expect(resetConversationMock).not.toHaveBeenCalled();

        // The new screen's button is live.
        await clickFix(callbacksOf(1));
        expect(handOffMock).toHaveBeenCalledTimes(1);
      });

      it("the agent's previewOrg run (a new command invocation) replaces the panel and ends the loop on success", async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);
        previewMock.mockResolvedValue(OK);

        await getPreviewHandler()(undefined, { source: 'agentforce-vibes', trigger: 'agent-tool' });

        expect(createdPanels[0].dispose).toHaveBeenCalled();
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith('simpleBrowser.show', OK.frontdoorUrl);
        expect(resetConversationMock).toHaveBeenCalledTimes(1);
      });

      it("the agent's previewOrg run failing fixably keeps the conversation for the next click", async () => {
        const callbacks = await startWithFixableFailure();
        await clickFix(callbacks);

        await getPreviewHandler()(undefined, { source: 'agentforce-vibes', trigger: 'agent-tool' });

        expect(resetConversationMock).not.toHaveBeenCalled();
        expect(createdPanels).toHaveLength(2);
        expect(callbacksOf(1).onFix).toBeDefined();
      });
    });

    describe('cancelling a hand-off in flight', () => {
      /** Click Fix with Vibes with a hand-off that stays in flight; return the signal it was given. */
      const startPendingFix = async (): Promise<{ signal: AbortSignal }> => {
        handOffMock.mockImplementation(() => new Promise(() => undefined));
        const callbacks = await startWithFixableFailure();
        callbacks.onFix!();
        await flush();
        return { signal: handOffMock.mock.calls[0][2] as AbortSignal };
      };

      it('hands the client a live signal', async () => {
        const { signal } = await startPendingFix();
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal.aborted).toBe(false);
      });

      it('cancels it when a new preview starts', async () => {
        const { signal } = await startPendingFix();
        await getPreviewHandler()();
        expect(signal.aborted).toBe(true);
      });

      it('cancels it when the extension is disposed', async () => {
        const { signal } = await startPendingFix();
        subscriptions.forEach(subscription => subscription.dispose?.());
        expect(signal.aborted).toBe(true);
      });

      it('cancels it when Try Again starts a new run, so a late result cannot repaint the error screen', async () => {
        handOffMock.mockImplementation(() => new Promise(() => undefined));
        // Core never makes a failure both retryable and fixable; this guards the day it does.
        const callbacks = await startWithFixableFailure(true, { ...FIXABLE, retryable: true });
        callbacks.onFix!();
        await flush();
        const signal = handOffMock.mock.calls[0][2] as AbortSignal;
        previewMock.mockResolvedValue(OK);

        callbacks.onRetry();

        expect(signal.aborted).toBe(true);
      });

      it('lets it go through when the user only closes the tab: the result shows in the chat', async () => {
        const { signal } = await startPendingFix();
        createdPanels[0].fireUserClose();
        expect(signal.aborted).toBe(false);
      });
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
    expect(previewMock).toHaveBeenLastCalledWith({ filePath: '/workspace/x.cls', seedData: { enabled: true } });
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
        updateErrorView: jest.fn(),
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
    expect(previewMock).toHaveBeenCalledWith({ filePath: undefined, seedData: { enabled: true } });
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
