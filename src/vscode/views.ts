import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import * as vscode from 'vscode';
import type { Controller } from '../host/controller';
import { escapeAttribute } from '../host/html';
import type { BlameTarget, CompareTarget, ConflictTarget, LinesTarget, SearchTarget } from '../shared/protocol';
import { visible } from '../shared/visible';

/** Views about something, such as a file. */
type TargetKind = 'lines' | 'blame' | 'conflict' | 'compare' | 'search';
type ViewKind = 'sidebar' | 'graph' | 'setup' | 'activity' | TargetKind;
type Target = LinesTarget | BlameTarget | ConflictTarget | CompareTarget | SearchTarget;

/** Loads the web app into a sidebar view or an editor tab. */
export class Views implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly sidebarId = 'gitplex.sidebar';
  private graph: vscode.WebviewPanel | undefined;
  private setup: vscode.WebviewPanel | undefined;
  private activity: vscode.WebviewPanel | undefined;
  /** Every file uses the same tab, so looking at many files doesn’t fill the editor with tabs. */
  private readonly tabs: Partial<Record<TargetKind, vscode.WebviewPanel>> = {};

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

  openActivity(): void {
    if (this.activity) {
      this.activity.reveal();
      return;
    }
    this.activity = this.createPanel('activity', 'Project Activity');
    this.activity.onDidDispose(() => (this.activity = undefined));
  }

  openLines(target: LinesTarget): void {
    this.openTab('lines', `Lines: ${visible(basename(target.path))}`, target);
  }

  openBlame(target: BlameTarget): void {
    this.openTab('blame', `Who changed: ${visible(basename(target.path))}`, target);
  }

  openConflict(target: ConflictTarget): void {
    this.openTab('conflict', `Conflicts: ${visible(basename(target.path))}`, target);
  }

  openCompare(target: CompareTarget): void {
    this.openTab('compare', 'Compare', target);
  }

  openSearch(target: SearchTarget): void {
    this.openTab('search', 'Search Files', target);
  }

  dispose(): void {
    this.graph?.dispose();
    this.setup?.dispose();
    this.activity?.dispose();
    for (const panel of Object.values(this.tabs)) panel?.dispose();
  }

  private openTab(kind: TargetKind, title: string, target: Target): void {
    this.tabs[kind]?.dispose();
    const panel = this.createPanel(kind, title, target);
    panel.onDidDispose(() => {
      if (this.tabs[kind] === panel) delete this.tabs[kind];
    });
    this.tabs[kind] = panel;
  }

  private createPanel(kind: ViewKind, title: string, target?: Target): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(`gitplex.${kind}`, title, vscode.ViewColumn.Active, {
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
    const post = (message: unknown) => {
      void webview.postMessage(message).then(undefined, () => undefined);
    };
    const disconnect = this.controller.connect(post, {
      primary: kind === 'sidebar',
      graph: kind === 'graph',
      ...(target ? { root: target.root } : {}),
    });
    const subscription = webview.onDidReceiveMessage((message) => void this.controller.receive(message, post));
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
    "base-uri 'none'",
    "form-action 'none'",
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
<title>GitPlex</title>
</head>
<body data-view="${kind}"${target ? ` data-target="${escapeAttribute(JSON.stringify(target))}"` : ''}>
<div id="root"></div>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}
