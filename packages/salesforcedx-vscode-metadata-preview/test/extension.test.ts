import * as vscode from 'vscode';
import { activate, deactivate } from '../src/extension';
import { previewMetadata } from '../src/commands/previewMetadata';
import { registerWatcherEvents } from '../src/watchers/watcherHandlers';
import { PluginManager } from '../src/framework/pluginManager';
import { OrgManager } from '@salesforce/salesforcedx-preview-org-utils';
import { Logger } from '@salesforce/salesforcedx-preview-core';

const pluginManagerGetPluginsMock = jest.fn();
const pluginManagerFindPluginForFileMock = jest.fn();
const previewMetadataMock = previewMetadata as jest.Mock;
const registerWatcherEventsMock = registerWatcherEvents as jest.Mock;

jest.mock('../src/commands/previewMetadata', () => ({
  previewMetadata: jest.fn()
}));

jest.mock('../src/watchers/watcherHandlers', () => ({
  registerWatcherEvents: jest.fn()
}));

jest.mock('../src/ui/VSCodeUIService', () => ({
  VSCodeUIService: jest.fn().mockImplementation(() => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn()
  }))
}));

jest.mock('../src/framework/pluginManager', () => ({
  PluginManager: jest.fn().mockImplementation(() => ({
    getPlugins: pluginManagerGetPluginsMock,
    findPluginForFile: pluginManagerFindPluginForFileMock
  }))
}));

jest.mock('@salesforce/salesforcedx-preview-core', () => ({
  Logger: class {
    static initializeOutputChannel = jest.fn();
    static disposeOutputChannel = jest.fn();
    info = jest.fn();
    warn = jest.fn();
    error = jest.fn();
  }
}));

jest.mock('@salesforce/salesforcedx-preview-org-utils', () => ({
  OrgManager: jest.fn()
}));

describe('extension', () => {
  const createContext = () =>
    ({
      subscriptions: []
    }) as any;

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
    const outputChannel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const watcher = { dispose: jest.fn() };
    const commandDisposable = { dispose: jest.fn() };
    const workspaceFolder = { uri: { fsPath: '/workspace/root' } };
    const activeEditor = {
      document: { uri: { fsPath: '/workspace/root/force-app/main/default/classes/MyClass.cls' } }
    };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(outputChannel);
    (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    (vscode.workspace as any).workspaceFolders = [workspaceFolder];
    (vscode.window as any).activeTextEditor = activeEditor;
    previewMetadataMock.mockReturnValue(commandDisposable);
    (OrgManager as jest.Mock).mockImplementation(() => ({ markPreviewOrgDirty: jest.fn() }));

    const context = createContext();
    activate(context);

    expect(vscode.window.createOutputChannel).toHaveBeenCalledWith('Metadata Preview');
    expect((Logger as any).initializeOutputChannel).toHaveBeenCalledWith(outputChannel);
    expect(PluginManager).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'sf.metadata.previewSupported', true);
    expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledTimes(1);
    expect(registerWatcherEventsMock).toHaveBeenCalledWith(watcher, expect.any(Object));
    expect(previewMetadataMock).toHaveBeenCalledWith(expect.any(Object), expect.any(Object), expect.any(Object));
    expect(context.subscriptions).toHaveLength(3);
    expect(context.subscriptions).toContain(watcher);
    expect(context.subscriptions).toContain(commandDisposable);
  });

  it('sets preview context to false and skips watcher without workspace folder', () => {
    const outputChannel = { appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() };
    const commandDisposable = { dispose: jest.fn() };
    (vscode.window.createOutputChannel as jest.Mock).mockReturnValue(outputChannel);
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
    previewMetadataMock.mockReturnValue(commandDisposable);
    (OrgManager as jest.Mock).mockImplementation(() => ({ markPreviewOrgDirty: jest.fn() }));

    const context = createContext();
    activate(context);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'sf.metadata.previewSupported', false);
    expect(vscode.workspace.createFileSystemWatcher).not.toHaveBeenCalled();
    expect(registerWatcherEventsMock).not.toHaveBeenCalled();
  });

  it('disposes the logger output channel on deactivate', () => {
    deactivate();
    expect((Logger as any).disposeOutputChannel).toHaveBeenCalledTimes(1);
  });
});
