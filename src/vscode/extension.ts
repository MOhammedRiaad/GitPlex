import * as vscode from 'vscode';
import { formatCommand, hidePassword } from '../shared/quote';
import type { Repository } from '../core/git/repository';
import { GitRunner } from '../core/git/runner';
import { Controller } from '../host/controller';
import { debounce } from '../host/debounce';
import { GIT_FILES, isInsideGitFolder, isOwnGitFile } from '../host/watching';
import { BlobProvider } from './blobs';
import { VsCodeEditor } from './editor';
import type { BlameTarget, CompareTarget, ConflictTarget, LinesTarget } from '../shared/protocol';
import type { OperationRequest } from '../shared/types';
import { Views } from './views';

/** Returns internals only to the end-to-end tests. */
export async function activate(context: vscode.ExtensionContext): Promise<{ controller: Controller } | undefined> {
  const log = vscode.window.createOutputChannel('Git UI', { log: true });
  const runner = new GitRunner({
    gitPath: configuredGitPath(),
    onCommand: ({ args, code, durationMs, stderr }) => {
      const line = `${hidePassword(formatCommand(args))} [${durationMs} ms]`;
      if (code === 0) log.debug(line);
      else log.info(`${line} exit code ${code}\n${hidePassword(stderr.trim())}`);
    },
  });
  const editor = new VsCodeEditor(log);
  const controller = new Controller(runner, editor);
  const views = new Views(context.extensionUri, controller);

  const refresh = debounce(() => void controller.refresh(), 300, 2000);
  let watchers: vscode.Disposable[] = [];
  controller.onRepositoryChange((repository) => {
    for (const watcher of watchers) watcher.dispose();
    watchers = repository ? watchRepository(repository, () => refresh.call()) : [];
  });

  const command = <T extends unknown[]>(name: string, run: (...args: T) => unknown) => vscode.commands.registerCommand(`gitUi.${name}`, run);
  /** Runs with the chosen file, or the one in the editor. */
  const withFile = async (uri: vscode.Uri | undefined, run: (path: string) => Promise<void>) => {
    const file = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (file?.scheme !== 'file') {
      await vscode.window.showInformationMessage('Open a file first.');
      return;
    }
    await run(file.fsPath).catch((error: Error) => vscode.window.showInformationMessage(error.message));
  };
  const startInSidebar = async (operation: OperationRequest) => {
    await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
    controller.requestOperation(operation);
  };
  context.subscriptions.push(
    log,
    refresh,
    { dispose: () => watchers.forEach((watcher) => watcher.dispose()) },
    BlobProvider.register(controller),
    vscode.window.registerWebviewViewProvider(Views.sidebarId, views),
    command('openGraph', () => views.openGraph()),
    command('openSetup', () => views.openSetup()),
    // Only for the views. It isn’t in the command palette, because it needs a target.
    command('openLines', (target: LinesTarget) => views.openLines(target)),
    command('openBlame', (target: BlameTarget) => views.openBlame(target)),
    command('openConflict', (target: ConflictTarget) => views.openConflict(target)),
    command('openCompare', (target: CompareTarget) => views.openCompare(target)),
    command('compare', () =>
      controller.showCompare().catch((error: Error) => vscode.window.showInformationMessage(error.message)),
    ),
    command('addToCommit', () => startInSidebar({ type: 'addToCommit', commit: '' })),
    command('moveCommits', () => startInSidebar({ type: 'moveCommits', commit: '', name: '' })),
    command('ignore', (uri?: vscode.Uri) =>
      withFile(uri, async (path) => {
        const { type } = await vscode.workspace.fs.stat(vscode.Uri.file(path));
        await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
        await controller.startIgnoring(path, type === vscode.FileType.Directory);
      }),
    ),
    command('applyPatch', async (uri?: vscode.Uri) => {
      await vscode.commands.executeCommand(`${Views.sidebarId}.focus`);
      await controller.startPatch(uri?.fsPath).catch((error: Error) => vscode.window.showInformationMessage(error.message));
    }),
    command('savePatch', () =>
      controller.savePatch({ staged: true }).catch((error: Error) => vscode.window.showInformationMessage(error.message)),
    ),
    command('fileHistory', (uri?: vscode.Uri) => withFile(uri, (path) => controller.showFileHistory(path))),
    command('blame', (uri?: vscode.Uri) => withFile(uri, (path) => controller.showBlame(path))),
    command('findBrokenCommit', () => startInSidebar({ type: 'bisectStart', good: '' })),
    command('addFolder', () => startInSidebar({ type: 'addWorktree', branch: '', create: true, folder: '' })),
    command('refresh', () => controller.discover()),
    command('undo', () => startInSidebar({ type: 'undo' })),
    command('redo', () => startInSidebar({ type: 'redo' })),
    command('stash', () => startInSidebar({ type: 'stash', message: '', untracked: true })),
    command('selectRepository', () => controller.selectRepository()),
    command('toggleMode', () => editor.setMode(editor.settings().mode === 'beginner' ? 'expert' : 'beginner')),
    command('showLog', () => log.show()),
    command('openGuide', () => vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#start`)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => controller.discover()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('gitUi')) refresh.call();
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) refresh.call();
    }),
  );
  await controller.discover();
  return context.extensionMode === vscode.ExtensionMode.Test ? { controller } : undefined;
}

export function deactivate(): void {}

function configuredGitPath(): string | undefined {
  const path = vscode.workspace.getConfiguration('git').get<string | string[] | null>('path');
  return (Array.isArray(path) ? path[0] : path) || undefined;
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
    watch(repository.root, '**', (path) => isInsideGitFolder(repository.root, path)),
    watch(repository.gitDir, GIT_FILES, isOwnGitFile),
    ...(repository.commonDir === repository.gitDir ? [] : [watch(repository.commonDir, GIT_FILES, isOwnGitFile)]),
  ];
}
