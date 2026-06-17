import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { Org } from '@salesforce/core';
import { PreviewEngine, type PreviewContext } from '@salesforce/metadata-preview-core';
import { VSCodePreviewStorage } from './adapters/vscodePreviewStorage';
import { VSCodeProjectFiles } from './adapters/vscodeProjectFiles';
import { VSCodeLogger } from './adapters/vscodeLogger';
import { VSCodeUIService } from './adapters/vscodeUIService';
import { DEFAULT_PROJECT_SOURCE } from './constants/constants';

let outputChannel: vscode.OutputChannel | undefined;
let isExecuting = false;

/**
 * Build the {@link PreviewContext} the engine needs at activation time.
 * VS Code: source connection comes from the user's currently authenticated
 * default org. App Studio's adapter would build this from request-scoped
 * alias resolution — same shape, different lookup path.
 */
const buildVSCodeContext = (channel: vscode.OutputChannel): PreviewContext => {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const projectId = workspaceRoot ? createHash('sha256').update(workspaceRoot).digest('hex') : undefined;

  return {
    storage: new VSCodePreviewStorage(),
    projectFiles: new VSCodeProjectFiles(),
    getSourceConnection: async () => (await Org.create()).getConnection(),
    ui: new VSCodeUIService(),
    logger: new VSCodeLogger(channel),
    projectId
  };
};

/**
 * Resolve the path of the file the user is acting on: the URI from the
 * command invocation if present, otherwise the active text editor's file.
 */
const getActiveFilePath = (uri?: vscode.Uri): string | undefined =>
  uri?.fsPath ?? vscode.window.activeTextEditor?.document.uri.fsPath;

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('Metadata Preview');

  const engine = new PreviewEngine(buildVSCodeContext(outputChannel));

  // Register the preview command. Engine.preview() handles plugin lookup,
  // org setup (or creation), deploy, permset assignment, and frontdoor URL
  // resolution; we just wrap the result in `simpleBrowser.show`.
  context.subscriptions.push(
    vscode.commands.registerCommand('sf.metadata.preview', async (uri?: vscode.Uri) => {
      if (isExecuting) {
        await vscode.window.showInformationMessage('Preview is already in progress');
        return;
      }
      isExecuting = true;
      try {
        const filePath = getActiveFilePath(uri);
        if (!filePath) {
          await vscode.window.showErrorMessage('No file selected for preview');
          return;
        }
        const result = await engine.preview({ filePath });
        if (result.status === 'ok') {
          await vscode.commands.executeCommand('simpleBrowser.show', result.frontdoorUrl);
        }
        // 'no-plugin' and 'failed' branches already surfaced via IUIService.
      } finally {
        isExecuting = false;
      }
    })
  );

  // Editor-button context key — controls when the "Preview in Org" title
  // button appears.
  const updateContext = (editor: vscode.TextEditor | undefined): void => {
    const supported = !!(editor?.document.uri.fsPath && engine.findPlugin(editor.document.uri.fsPath));
    void vscode.commands.executeCommand('setContext', 'sf.metadata.previewSupported', supported);
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updateContext));
  updateContext(vscode.window.activeTextEditor);

  // File-watcher: any change/create marks every preview org dirty so the
  // next preview re-deploys; any delete clears all preview orgs.
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder) {
    const pattern = new vscode.RelativePattern(folder, `${DEFAULT_PROJECT_SOURCE}/**/*`);
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    watcher.onDidChange(() => {
      void engine.markDirty();
    });
    watcher.onDidCreate(() => {
      void engine.markDirty();
    });
    watcher.onDidDelete(() => {
      void engine.deleteAll();
    });
    context.subscriptions.push(watcher);
  }
}

export function deactivate(): void {
  // Disposing the output channel is all that's needed — the engine holds no
  // global state of its own.
  outputChannel?.dispose();
  outputChannel = undefined;
}
