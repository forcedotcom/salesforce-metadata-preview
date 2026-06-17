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
jest.mock('../src/adapters/vscodeUIService', () => ({
  VSCodeUIService: jest.fn().mockImplementation(() => ({}))
}));

const createContext = () =>
  ({
    subscriptions: []
  }) as any;

describe('extension', () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
    // simpleBrowser.show must NOT be called for non-ok results.
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('simpleBrowser.show', expect.anything());
  });

  it('preview command does not open simpleBrowser when engine returns failed', async () => {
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

    previewMock.mockResolvedValue({ status: 'failed', reason: 'org-setup-failed' });

    activate(createContext());
    await registered?.();

    expect(previewMock).toHaveBeenCalledWith({ filePath: '/workspace/x.cls' });
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('simpleBrowser.show', expect.anything());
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
