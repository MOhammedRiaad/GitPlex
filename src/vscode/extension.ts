import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { formatCommand, hidePassword } from '../shared/quote';
import { visible } from '../shared/visible';
import type { Repository } from '../core/git/repository';
import { GitRunner } from '../core/git/runner';
import { Controller } from '../host/controller';
import { debounce } from '../host/debounce';
import { GIT_FILES, isInsideGitFolder, isOwnGitFile } from '../host/watching';
import { BlobProvider } from './blobs';
import { createCounter } from './counter';
import { VsCodeEditor } from './editor';
import { MENU_ACTIONS } from '../shared/menu';
import type { BlameTarget, CompareTarget, ConflictTarget, LinesTarget, SearchTarget } from '../shared/protocol';
import type { OperationRequest } from '../shared/types';
import { Views } from './views';

/** Says why something didn’t work. The message can quote names from the repository. */
const explain = (error: Error) => vscode.window.showInformationMessage(visible(error.message));

/** Returns internals only to the end-to-end tests. */
export async function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel('GitPlex', { log: true });
  const report = (error: unknown) => log.error(visible(error instanceof Error ? (error.stack ?? error.message) : String(error)));
  const runner = new GitRunner({
    gitPath: configuredGitPath(),
    onCommand: ({ args, code, durationMs, stderr }) => {
      const line = `${visible(hidePassword(formatCommand(args)))} [${durationMs} ms]`;
      if (code === 0) log.debug(line);
      // Progress is written over itself with a return, which isn’t something to mark.
      else log.info(`${line} exit code ${code}\n${visible(hidePassword(stderr.trim()).replace(/\r\n?/g, '\n'))}`);
    },
  });
  const editor = new VsCodeEditor(log);
  const controller = new Controller(runner, editor);
  const views = new Views(context.extensionUri, controller);

  const counter = createCounter();
  controller.onCount(counter.show);
  /** The end-to-end tests replace this, because their window can be behind others. */
  const attention = { focused: () => vscode.window.state.focused };
  const safeRefresh = () => {
    if (controller.isExecuting) return;
    // Without a view there’s only the number on the icon, which can wait until the window is looked at.
    if (!controller.hasViews && !(editor.settings().countChanges && attention.focused())) return;
    void controller.refresh().catch(report);
  };
  const refresh = debounce(safeRefresh, 300, 2000);
  // Slower when it’s only for the number, to stay out of the way.
  const recount = debounce(safeRefresh, 1000, 10_000);
  const changed = () => {
    if (!controller.isExecuting) (controller.hasViews ? refresh : recount).call();
  };
  let watchers: vscode.Disposable[] = [];
  controller.onRepositoryChange((repository) => {
    for (const watcher of watchers) watcher.dispose();
    watchers = repository
      ? watchRepository(repository, changed)
      : [];
  });

  const command = <T extends unknown[]>(name: string, run: (...args: T) => unknown) => vscode.commands.registerCommand(`gitplex.${name}`, run);
  /** Runs with the chosen file, or the one in the editor. */
  const withFile = async (uri: vscode.Uri | undefined, run: (path: string) => Promise<void>) => {
    const file = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (file?.scheme !== 'file') {
      await vscode.window.showInformationMessage('Open a file first.');
      return;
    }
    await run(file.fsPath).catch(explain);
  };
  /** The page of a file, with the lines that are selected when it’s the one in the editor. */
  const linkFile = (action: 'open' | 'copy') => (uri?: vscode.Uri, others?: unknown) =>
    withFile(uri, async (path) => {
      const active = vscode.window.activeTextEditor;
      // The explorer passes the list of chosen files, and then lines don’t matter.
      const here = !Array.isArray(others) && active?.document.uri.fsPath === path ? active : undefined;
      let lines: { from: number; to: number } | undefined;
      if (here && (action === 'copy' || !here.selection.isEmpty)) {
        const { start, end } = here.selection;
        // A selection that ends before the first character of a line doesn’t have that line.
        const last = end.line > start.line && end.character === 0 ? end.line - 1 : end.line;
        lines = { from: start.line + 1, to: last + 1 };
        if (here.document.isDirty) {
          await vscode.window.showInformationMessage('Save the file first, so that the lines can be matched.');
          return;
        }
      }
      await controller.linkToFile(path, action, lines);
    });
  const startInSidebar = async (operation: OperationRequest) => {
    await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
    controller.requestOperation(operation);
  };
  const safeDiscover = () => {
    void controller.discover().catch(report);
  };
  context.subscriptions.push(
    log,
    refresh,
    recount,
    counter,
    views,
    controller,
    { dispose: () => watchers.forEach((watcher) => watcher.dispose()) },
    BlobProvider.register(controller),
    vscode.window.registerWebviewViewProvider(Views.sidebarId, views),
    command('openGraph', () => views.openGraph()),
    command('openSetup', () => views.openSetup()),
    command('openActivity', () => views.openActivity()),
    command('copyLink', linkFile('copy')),
    command('openOnWebsite', linkFile('open')),
    command('findAction', async () => {
      await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
      controller.requestFind();
    }),
    // Only for the views. It isn’t in the command palette, because it needs a target.
    command('openLines', (target: LinesTarget) => {
      if (target && typeof target.path === 'string' && (target.side === 'staged' || target.side === 'unstaged')) views.openLines(target);
    }),
    command('openBlame', (target: BlameTarget) => {
      if (target && typeof target.path === 'string') views.openBlame(target);
    }),
    command('openConflict', (target: ConflictTarget) => {
      if (target && typeof target.path === 'string') views.openConflict(target);
    }),
    command('openCompare', (target: CompareTarget) => {
      if (target && typeof target.left === 'string' && typeof target.right === 'string') views.openCompare(target);
    }),
    command('openSearch', (target: SearchTarget) => {
      if (target && typeof target.version === 'string') views.openSearch(target);
    }),
    command('searchFiles', () => controller.showSearch().catch(explain)),
    command('compare', () =>
      controller.showCompare().catch(explain),
    ),
    command('addToCommit', () => startInSidebar({ type: 'addToCommit', commit: '' })),
    command('spreadChanges', () => startInSidebar({ type: 'spreadChanges', pushed: false })),
    command('moveCommits', () => startInSidebar({ type: 'moveCommits', commit: '', name: '' })),
    command('cleanUpBranches', () => startInSidebar({ type: 'deleteBranches', branches: [] })),
    command('ignore', (uri?: vscode.Uri) =>
      withFile(uri, async (path) => {
        const { type } = await vscode.workspace.fs.stat(vscode.Uri.file(path));
        await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
        await controller.startIgnoring(path, type === vscode.FileType.Directory);
      }),
    ),
    command('removeFromHistory', async (uri?: vscode.Uri) => {
      if (!uri) return startInSidebar({ type: 'removeFromHistory', path: '', ignore: true });
      await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
      await withFile(uri, (path) => controller.startRemoving(path));
    }),
    command('renameFile', (uri?: vscode.Uri) =>
      withFile(uri, async (path) => {
        await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
        await controller.startRenaming(path);
      }),
    ),
    command('setRunnable', (uri?: vscode.Uri) =>
      withFile(uri, async (path) => {
        await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
        await controller.startMarking(path);
      }),
    ),
    command('fixLineEndings', () => startInSidebar({ type: 'fixLineEndings' })),
    command('saveArchive', () => controller.saveArchive().catch(explain)),
    command('saveBackup', () => controller.saveBackup().catch(explain)),
    command('openBackup', () => controller.openBackup().catch(explain)),
    command('getPullRequest', () => startInSidebar({ type: 'getPullRequest', which: '' })),
    command('applyPatch', async (uri?: vscode.Uri) => {
      if (uri && uri.scheme !== 'file') {
        await vscode.window.showInformationMessage('Choose a patch file on disk.');
        return;
      }
      await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
      await controller.startPatch(uri?.fsPath).catch(explain);
    }),
    command('savePatch', () =>
      controller.savePatch({ staged: true }).catch(explain),
    ),
    command('fileHistory', (uri?: vscode.Uri) => withFile(uri, (path) => controller.showFileHistory(path))),
    command('blame', (uri?: vscode.Uri) => withFile(uri, (path) => controller.showBlame(path))),
    command('findBrokenCommit', () => startInSidebar({ type: 'bisectStart', good: '' })),
    command('addFolder', () => startInSidebar({ type: 'addWorktree', branch: '', create: true, folder: '' })),
    command('refresh', () => controller.discover().catch(report)),
    command('undo', () => startInSidebar({ type: 'undo' })),
    command('redo', () => startInSidebar({ type: 'redo' })),
    command('stash', () => startInSidebar({ type: 'stash', message: '', untracked: true })),
    command('selectRepository', () =>
      controller.selectRepository().catch(report),
    ),
    command('toggleMode', async () => {
      await editor.setMode(editor.settings().mode === 'beginner' ? 'expert' : 'beginner');
      await controller.refresh();
    }),
    command('showLog', () => log.show()),
    command('openGuide', () => vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#start`)),
    vscode.workspace.onDidChangeWorkspaceFolders(safeDiscover),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('gitplex.countChanges')) void controller.updateCount().catch(report);
      if (event.affectsConfiguration('gitplex') && controller.hasViews) refresh.call();
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) changed();
    }),
  );
  // Only for the menus that a right click opens in the views, so they aren’t in the command palette.
  for (const action of MENU_ACTIONS) context.subscriptions.push(command(`menu.${action}`, (argument: unknown) => controller.runMenu(action, argument).catch(explain)));
  await controller.discover();
  return context.extensionMode === vscode.ExtensionMode.Test ? { controller, counter, attention } : undefined;
}

export function deactivate(): void {}

function configuredGitPath(): string | undefined {
  const path = vscode.workspace.getConfiguration('git').get<string | string[] | null>('path');
  if (typeof path === 'string') return path || undefined;
  if (Array.isArray(path)) {
    const candidates = path.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
    return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
  }
  return undefined;
}

/** Notices edits, and Git commands that run outside this extension. */
function watchRepository(repository: Repository, onChange: () => void): vscode.Disposable[] {
  const watch = (folder: string, pattern: string, ignore: (path: string) => boolean) => {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(folder), pattern),
    );
    const handle = (uri: vscode.Uri) => {
      if (!ignore(uri.fsPath)) onChange();
    };
    watcher.onDidChange(handle);
    watcher.onDidCreate(handle);
    watcher.onDidDelete(handle);
    return watcher;
  };
  return [
    watch(repository.root, '**', (path) => isInsideGitFolder(repository.root, path) || /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(path)),
    watch(repository.gitDir, GIT_FILES, isOwnGitFile),
    ...(repository.commonDir === repository.gitDir ? [] : [watch(repository.commonDir, GIT_FILES, isOwnGitFile)]),
  ];
}
