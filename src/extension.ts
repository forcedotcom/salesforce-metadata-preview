import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

export function activate(context: vscode.ExtensionContext) {
  const webviewDisposable = vscode.commands.registerCommand(
    'salesforceMetadataPreviewer.openHelloWebview',
    () => {
      const panel = vscode.window.createWebviewPanel(
        'salesforceMetadataPreviewerHello', // Identifies the type of the webview. Used internally
        'Salesforce Hello Webview', // Title of the panel displayed to the user
        vscode.ViewColumn.Beside, // Open in a split pane next to the active editor
        {
          enableScripts: true
        }
      );

      const htmlPath = path.join(
        context.extensionPath,
        'out',
        'webview',
        'preview.html'
      );

      try {
        const previewUrl = 'https://orgfarm-59f819ad71.test1.lightning.pc-rnd.force.com/lightning/app/06mVW000003BJonYAG';
        const baseHtml = fs.readFileSync(htmlPath, 'utf8');

        const cssUri = panel.webview.asWebviewUri(
          vscode.Uri.file(
            path.join(
              context.extensionPath,
              'out',
              'webview',
              'preview.css'
            )
          )
        );

        const jsUri = panel.webview.asWebviewUri(
          vscode.Uri.file(
            path.join(
              context.extensionPath,
              'out',
              'webview',
              'preview.js'
            )
          )
        );

        // const cspSource = panel.webview.cspSource;

        const html = baseHtml
          .replace(/\$\{cssUri\}/g, cssUri.toString())
          .replace(/\$\{jsUri\}/g, jsUri.toString());
          // .replace(/\$\{cspSource\}/g, cspSource);

        panel.webview.html = html;
        panel?.webview.postMessage({
          command: 'loadPreview',
          previewUrl
        });
      } catch (error) {
        vscode.window.showErrorMessage(
          `Failed to load webview HTML from ${htmlPath}: ${String(error)}`
        );
      }
    }
  );

  context.subscriptions.push(webviewDisposable);
}

export function deactivate() {
  // Clean up any resources if needed when the extension is deactivated.
}
