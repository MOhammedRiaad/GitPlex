import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { Controller } from '../host/controller';

type ViewKind = 'sidebar' | 'graph';

/** Loads the web app into a sidebar view or an editor tab. */
export class Views implements vscode.WebviewViewProvider {
  static readonly sidebarId = 'gitUi.sidebar';
  private panel: vscode.WebviewPanel | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: Controller,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const disconnect = this.attach(view.webview, 'sidebar');
    view.onDidDispose(disconnect);
  }

  openGraph(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel('gitUi.graph', 'Commit Graph', vscode.ViewColumn.Active, {
      retainContextWhenHidden: true,
    });
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    const disconnect = this.attach(panel.webview, 'graph');
    panel.onDidDispose(() => {
      disconnect();
      this.panel = undefined;
    });
    this.panel = panel;
  }

  private attach(webview: vscode.Webview, kind: ViewKind): () => void {
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist');
    webview.options = { enableScripts: true, localResourceRoots: [dist] };
    const post = (message: unknown) => void webview.postMessage(message);
    const disconnect = this.controller.connect(post, { primary: kind === 'sidebar' });
    const subscription = webview.onDidReceiveMessage((message) => this.controller.receive(message, post));
    webview.html = page(webview, dist, kind);
    return () => {
      disconnect();
      subscription.dispose();
    };
  }
}

function page(webview: vscode.Webview, dist: vscode.Uri, kind: ViewKind): string {
  const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(dist, name)).toString();
  const nonce = randomBytes(16).toString('base64');
  // Inline style attributes position rows in the graph. Inline scripts stay blocked.
  const policy = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${asset('webview.css')}">
<title>Git UI</title>
</head>
<body data-view="${kind}">
<div id="root"></div>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}
