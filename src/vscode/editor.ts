import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import type { Repository } from '../core/git/repository';
import type { Editor, HostSettings } from '../host/controller';
import type { BlameTarget, CompareTarget, ConflictTarget, LinesTarget, Params, SearchTarget } from '../shared/protocol';
import type { Mode } from '../shared/types';
import { visible } from '../shared/visible';
import { BlobProvider } from './blobs';

const MODES = new Set<Mode>(['beginner', 'expert']);
const PREVIEWS = new Set<HostSettings['preview']>(['auto', 'always', 'risky']);

function isTextRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string');
}

export class VsCodeEditor implements Editor {
  constructor(private readonly log: vscode.LogOutputChannel) {}

  settings(): HostSettings {
    const config = vscode.workspace.getConfiguration('gitplex');
    const rawMode = config.get<Mode>('mode', 'beginner');
    const rawPreview = config.get<HostSettings['preview']>('preview', 'auto');
    const rawMB = config.get<number>('restorePoints.maxFileSizeMB', 10);
    const maxMB = typeof rawMB === 'number' && Number.isFinite(rawMB) && rawMB >= 0 ? Math.min(rawMB, 1024) : 10;
    const websites = config.get<unknown>('websites');
    return {
      websites: isTextRecord(websites) ? websites : {},
      mode: MODES.has(rawMode) ? rawMode : 'beginner',
      preview: PREVIEWS.has(rawPreview) ? rawPreview : 'auto',
      maxFileSize: maxMB * 1024 * 1024,
      countChanges: config.get<boolean>('countChanges', true) !== false,
    };
  }

  async setMode(mode: Mode): Promise<void> {
    await vscode.workspace.getConfiguration('gitplex').update('mode', mode, vscode.ConfigurationTarget.Global);
  }

  folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === 'file')
      .map((folder) => folder.uri.fsPath);
  }

  async openDiff(repository: Repository, { path, origPath, side, commit, from }: Params<'openDiff'>): Promise<void> {
    const name = basename(path);
    const onDisk = vscode.Uri.file(join(repository.root, path));
    const at = (revision: string | null, file = path) => BlobProvider.uri(repository, revision, file);
    const diskExists = async (uri: vscode.Uri) =>
      vscode.workspace.fs.stat(uri).then(
        () => true,
        () => false,
      );
    // Check blob existence via `git cat-file -e` instead of buffering the full file via BlobProvider.stat().
    const blobOrEmpty = async (revision: string, file = path) =>
      (await repository.blobExists(revision, file)) ? at(revision, file) : at(null);
    const diskOrEmpty = async (uri: vscode.Uri) => ((await diskExists(uri)) ? uri : at(null));

    if (side === 'conflicted') {
      if (!(await diskExists(onDisk))) {
        void vscode.window.showInformationMessage(visible(`“${name}” isn’t on disk. Choose whether to keep or delete it from the sidebar.`));
        return;
      }
      await vscode.window.showTextDocument(onDisk);
      return;
    }
    let left: vscode.Uri;
    let right: vscode.Uri;
    let title: string;
    if (commit) {
      const parent = from ?? (await repository.resolve(`${commit}^`));
      left = parent ? await blobOrEmpty(parent, origPath) : at(null);
      right = await blobOrEmpty(commit);
      title = `${name} (${from ? `${from.slice(0, 7)} and ` : ''}${commit.slice(0, 7)})`;
    } else if (side === 'staged') {
      left = await blobOrEmpty('HEAD', origPath);
      right = await blobOrEmpty('');
      title = `${name} (staged)`;
    } else {
      left = await blobOrEmpty('');
      right = await diskOrEmpty(onDisk);
      title = `${name} (not staged)`;
    }
    await vscode.commands.executeCommand('vscode.diff', left, right, visible(title), { preview: true });
  }

  async openGraph(): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openGraph');
  }

  async openLines(target: LinesTarget): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openLines', target);
  }

  async openBlame(target: BlameTarget): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openBlame', target);
  }

  async openConflict(target: ConflictTarget): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openConflict', target);
  }

  async openCompare(target: CompareTarget): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openCompare', target);
  }

  async openActivity(): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openActivity');
  }

  async openSearch(target: SearchTarget): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openSearch', target);
  }

  async openVersion(repository: Repository, commit: string, path: string, line: number): Promise<void> {
    if (!(await repository.blobExists(commit, path))) throw new Error(`“${basename(path)}” isn’t in that version.`);
    const at = new vscode.Position(line - 1, 0);
    await vscode.window.showTextDocument(BlobProvider.uri(repository, commit, path), { preview: true, selection: new vscode.Range(at, at) });
  }

  async openWebsite(url: string): Promise<void> {
    // A Uri would be encoded a second time, which breaks questions and branch names in the address.
    // VS Code takes the text as it is.
    await vscode.env.openExternal(url as unknown as vscode.Uri);
  }

  async copyText(text: string, done = 'Link copied'): Promise<void> {
    await vscode.env.clipboard.writeText(text);
    vscode.window.setStatusBarMessage(done, 4000);
  }

  offerSettings(message: string, setting: string): void {
    const open = 'Open Settings';
    void vscode.window.showInformationMessage(visible(message), open).then((choice) => {
      if (choice === open) void vscode.commands.executeCommand('workbench.action.openSettings', setting);
    });
  }

  async openSetup(): Promise<void> {
    await vscode.commands.executeCommand('gitplex.openSetup');
  }

  async saveFile(name: string, content: Buffer, root?: string): Promise<void> {
    const folder = root
      ? vscode.Uri.file(root)
      : vscode.workspace.workspaceFolders?.find((candidate) => candidate.uri.scheme === 'file')?.uri;
    const target = await vscode.window.showSaveDialog({
      // Next to the project and not in it, where Git would show the file as a new one.
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, '..', name) } : {}),
      filters: { Patches: ['patch', 'diff'] },
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, content);
    void vscode.window.showInformationMessage(visible(`Saved ${basename(target.fsPath)}. Anyone with the project can apply it.`));
  }

  async pickArchive(name: string, root: string): Promise<string | undefined> {
    const target = await vscode.window.showSaveDialog({
      title: 'Save as a zip file',
      defaultUri: vscode.Uri.joinPath(vscode.Uri.file(root), '..', name),
      filters: { 'Zip files': ['zip'] },
    });
    return target?.fsPath;
  }

  showSaved(path: string, note?: string): void {
    const show = 'Show in Folder';
    void vscode.window.showInformationMessage(visible(`Saved ${basename(path)}.${note ? ` ${note}` : ''}`), show).then((choice) => {
      if (choice === show) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path));
    });
  }

  async pickBackupTarget(name: string, root: string): Promise<string | undefined> {
    const target = await vscode.window.showSaveDialog({
      title: 'Save a backup',
      defaultUri: vscode.Uri.joinPath(vscode.Uri.file(root), '..', name),
      filters: { Backups: ['bundle'] },
    });
    return target?.fsPath;
  }

  async pickBackup(): Promise<{ file: string; parent: string } | undefined> {
    const files = await vscode.window.showOpenDialog({
      title: 'Choose a backup',
      openLabel: 'Use this backup',
      filters: { Backups: ['bundle'], 'All files': ['*'] },
    });
    if (!files?.[0]) return undefined;
    const parents = await vscode.window.showOpenDialog({
      title: 'Where to create the project',
      openLabel: 'Create it here',
      canSelectFiles: false,
      canSelectFolders: true,
      defaultUri: vscode.Uri.joinPath(files[0], '..'),
    });
    return parents?.[0] ? { file: files[0].fsPath, parent: parents[0].fsPath } : undefined;
  }

  async pickPatch(): Promise<string | undefined> {
    const files = await vscode.window.showOpenDialog({
      title: 'Choose a patch',
      openLabel: 'Look at this patch',
      filters: { Patches: ['patch', 'diff', 'mbox', 'eml'], 'All files': ['*'] },
    });
    return files?.[0]?.fsPath;
  }

  async openFile(path: string): Promise<void> {
    await vscode.window.showTextDocument(vscode.Uri.file(path));
  }

  async openFolder(path: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), { forceNewWindow: true });
  }

  async pickRepository(repositories: Repository[]): Promise<Repository | undefined> {
    const items = repositories.map((repository) => ({
      label: visible(repository.name),
      description: visible(repository.root),
      repository,
    }));
    const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Choose a repository' });
    return choice?.repository;
  }

  async initRepository(): Promise<void> {
    try {
      await vscode.commands.executeCommand('git.init');
    } catch {
      throw new Error('VS Code’s built-in Git extension is disabled. Enable it or run “git init” in a terminal.');
    }
  }

  async cloneRepository(): Promise<void> {
    try {
      await vscode.commands.executeCommand('git.clone');
    } catch {
      throw new Error('VS Code’s built-in Git extension is disabled. Enable it or run “git clone” in a terminal.');
    }
  }

  showLog(): void {
    this.log.show();
  }

  async withProgress<T>(title: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      async (_progress, token) => {
        const controller = new AbortController();
        if (token.isCancellationRequested) controller.abort();
        const subscription = token.onCancellationRequested(() => controller.abort());
        try {
          return await task(controller.signal);
        } finally {
          subscription.dispose();
        }
      },
    );
  }
}
