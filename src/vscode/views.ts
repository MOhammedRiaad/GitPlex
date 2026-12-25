import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import * as vscode from 'vscode';
import type { Controller } from '../host/controller';
import { escapeAttribute } from '../host/html';
import type { BlameTarget, LinesTarget } from '../shared/protocol';

type ViewKind = 'sidebar' | 'graph' | 'lines' | 'setup' | 'blame';
type Target = LinesTarget | BlameTarget;

/** Loads the web app into a sidebar view or an editor tab. */
export class Views implements vscode.WebviewViewProvider {
  static readonly sidebarId = 'gitUi.sidebar';
  private graph: vscode.WebviewPanel | undefined;
  private setup: vscode.WebviewPanel | undefined;
  /** Every file uses the same tab, so looking at many files doesn’t fill the editor with tabs. */
  private readonly files: { lines?: vscode.WebviewPanel; blame?: vscode.WebviewPanel } = {};

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: Controller,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const disconnect = this.attach(view.webview, 'sidebar');
    view.onDidDispose(disconnect);
  }

  openGraph(): void {
    if (this.graph) {
      this.graph.reveal();
      return;
    }
    this.graph = this.createPanel('graph', 'Commit Graph');
    this.graph.onDidDispose(() => (this.graph = undefined));
  }

  openSetup(): void {
    if (this.setup) {
      this.setup.reveal();
      return;
    }
    this.setup = this.createPanel('setup', 'Project Setup');
    this.setup.onDidDispose(() => (this.setup = undefined));
  }

  openLines(target: LinesTarget): void {
    this.openFile('lines', `Lines: ${basename(target.path)}`, target);
  }

  openBlame(target: BlameTarget): void {
    this.openFile('blame', `Who changed: ${basename(target.path)}`, target);
  }

  private openFile(kind: 'lines' | 'blame', title: string, target: Target): void {
    this.files[kind]?.dispose();
    const panel = this.createPanel(kind, title, target);
    panel.onDidDispose(() => {
      if (this.files[kind] === panel) delete this.files[kind];
    });
    this.files[kind] = panel;
  }

  private createPanel(kind: ViewKind, title: string, target?: Target): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(`gitUi.${kind}`, title, vscode.ViewColumn.Active, {
      // The setup page reads a lot after every change, so it starts over instead of staying up to date unseen.
      retainContextWhenHidden: kind !== 'setup',
    });
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    const disconnect = this.attach(panel.webview, kind, target);
    panel.onDidDispose(disconnect);
    return panel;
  }

  private attach(webview: vscode.Webview, kind: ViewKind, target?: Target): () => void {
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist');
    webview.options = { enableScripts: true, localResourceRoots: [dist] };
    const post = (message: unknown) => void webview.postMessage(message);
    const disconnect = this.controller.connect(post, { primary: kind === 'sidebar', graph: kind === 'graph' });
    const subscription = webview.onDidReceiveMessage((message) => this.controller.receive(message, post));
    webview.html = page(webview, dist, kind, target);
    return () => {
      disconnect();
      subscription.dispose();
    };
  }
}

function page(webview: vscode.Webview, dist: vscode.Uri, kind: ViewKind, target?: Target): string {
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
<body data-view="${kind}"${target ? ` data-target="${escapeAttribute(JSON.stringify(target))}"` : ''}>
<div id="root"></div>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}
