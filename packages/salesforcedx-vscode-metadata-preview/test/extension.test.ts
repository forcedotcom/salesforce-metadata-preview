import * as vscode from 'vscode';
import { activate, deactivate } from '../src/extension';
import { previewMetadata } from '../src/commands/previewMetadata';
import { registerWatcherEvents } from '../src/watchers/watcherHandlers';

const pluginManagerLoadMock = jest.fn();
const pluginManagerGetPluginsMock = jest.fn();
const pluginManagerFindPluginForFileMock = jest.fn();
const previewMetadataMock = previewMetadata as jest.Mock;
const registerWatcherEventsMock = registerWatcherEvents as jest.Mock;

jest.mock('../src/commands/previewMetadata', () => ({
  previewMetadata: jest.fn(),
  clearExecutingPreviews: jest.fn()
}));

jest.mock('../src/watchers/watcherHandlers', () => ({
  registerWatcherEvents: jest.fn()
}));

jest.mock('@salesforce/metadata-preview-core', () => ({
  PluginManager: jest.fn().mockImplementation(() => ({
    loadPlugins: pluginManagerLoadMock,
    getPlugins: pluginManagerGetPluginsMock,
    findPluginForFile: pluginManagerFindPluginForFileMock
  })),
  OrgManager: jest.fn().mockImplementation(() => ({
    markPreviewOrgDirty: jest.fn(),
    deleteAllPreviewOrgs: jest.fn()
  })),
  PreviewOrgLoader: jest.fn().mockImplementation(() => ({}))
}));

jest.mock('../src/platform', () => ({
  VSCodePlatformContext: jest.fn().mockImplementation(() => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    ui: { showError: jest.fn(), showWarning: jest.fn(), showInfo: jest.fn(), withProgress: jest.fn() },
    fileSystem: {},
    previewOrgStore: {},
    sourceOrgResolver: {},
    dispose: jest.fn()
  })),
  VSCodeLogger: jest.fn().mockImplementation(() => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  }))
}));

describe('extension', () => {
  const createContext = () => ({ subscriptions: [] }) as any;

  beforeEach(() => {
    jest.clearAllMocks();
    pluginManagerGetPluginsMock.mockReturnValue([{ metadata: { name: 'Apex Class' } }]);
    pluginManagerFindPluginForFileMock.mockReturnValue({ metadata: { name: 'Apex Class' } });
    (vscode.commands.executeCommand as jest.Mock).mockResolvedValue(undefined);
    (vscode.window.onDidChangeActiveTextEditor as jest.Mock).mockImplementation(
      (_handler: (editor: unknown) => void) => ({ dispose: jest.fn() })
    );
  });

  it('activates extension and wires command, context updates, and watchers', () => {
    const watcher = { dispose: jest.fn(), onDidChange: jest.fn(), onDidCreate: jest.fn(), onDidDelete: jest.fn() };
    const commandDisposable = { dispose: jest.fn() };
    const workspaceFolder = { uri: { fsPath: '/workspace/root' } };
    const activeEditor = {
      document: { uri: { fsPath: '/workspace/root/force-app/main/default/classes/MyClass.cls' } }
    };
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [workspaceFolder];
    (vscode.window as any).activeTextEditor = activeEditor;
    previewMetadataMock.mockReturnValue(commandDisposable);

    const context = createContext();
    activate(context);

    expect(pluginManagerLoadMock).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'sf.metadata.previewSupported', true);
    expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledTimes(1);
    expect(registerWatcherEventsMock).toHaveBeenCalledWith(watcher, expect.any(Object), expect.any(Object));
    expect(previewMetadataMock).toHaveBeenCalled();
    expect(context.subscriptions).toContain(watcher);
    expect(context.subscriptions).toContain(commandDisposable);
  });

  it('sets preview context to false without workspace folder', () => {
    const commandDisposable = { dispose: jest.fn() };
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    previewMetadataMock.mockReturnValue(commandDisposable);

    const context = createContext();
    activate(context);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'sf.metadata.previewSupported', false);
    expect(vscode.workspace.createFileSystemWatcher).not.toHaveBeenCalled();
    expect(registerWatcherEventsMock).not.toHaveBeenCalled();
  });

  it('disposes platform context on deactivate', () => {
    const commandDisposable = { dispose: jest.fn() };
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    previewMetadataMock.mockReturnValue(commandDisposable);
    activate(createContext());

    deactivate();
    // Should not throw and should clean up
  });
});
