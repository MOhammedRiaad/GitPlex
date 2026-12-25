import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import type { Repository } from '../core/git/repository';
import type { Editor, HostSettings } from '../host/controller';
import type { BlameTarget, CompareTarget, ConflictTarget, LinesTarget, Params } from '../shared/protocol';
import type { Mode } from '../shared/types';
import { BlobProvider } from './blobs';

export class VsCodeEditor implements Editor {
  constructor(private readonly log: vscode.LogOutputChannel) {}

  settings(): HostSettings {
    const config = vscode.workspace.getConfiguration('gitUi');
    return {
      mode: config.get<Mode>('mode', 'beginner'),
      preview: config.get<HostSettings['preview']>('preview', 'auto'),
      maxFileSize: config.get<number>('restorePoints.maxFileSizeMB', 10) * 1024 * 1024,
    };
  }

  async setMode(mode: Mode): Promise<void> {
    await vscode.workspace.getConfiguration('gitUi').update('mode', mode, vscode.ConfigurationTarget.Global);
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
    const exists = async (uri: vscode.Uri) =>
      vscode.workspace.fs.stat(uri).then(
        () => true,
        () => false,
      );
    const orEmpty = async (uri: vscode.Uri) => ((await exists(uri)) ? uri : at(null));

    if (side === 'conflicted') {
      await vscode.window.showTextDocument(onDisk);
      return;
    }
    let left: vscode.Uri;
    let right: vscode.Uri;
    let title: string;
    if (commit) {
      const parent = from ?? (await repository.resolve(`${commit}^`));
      left = parent ? await orEmpty(at(parent, origPath)) : at(null);
      right = await orEmpty(at(commit));
      title = `${name} (${from ? `${from.slice(0, 7)} and ` : ''}${commit.slice(0, 7)})`;
    } else if (side === 'staged') {
      left = await orEmpty(at('HEAD', origPath));
      right = await orEmpty(at(''));
      title = `${name} (staged)`;
    } else {
      left = await orEmpty(at(''));
      right = await orEmpty(onDisk);
      title = `${name} (not staged)`;
    }
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
  }

  async openGraph(): Promise<void> {
    await vscode.commands.executeCommand('gitUi.openGraph');
  }

  async openLines(target: LinesTarget): Promise<void> {
    await vscode.commands.executeCommand('gitUi.openLines', target);
  }

  async openBlame(target: BlameTarget): Promise<void> {
    await vscode.commands.executeCommand('gitUi.openBlame', target);
  }

  async openConflict(target: ConflictTarget): Promise<void> {
    await vscode.commands.executeCommand('gitUi.openConflict', target);
  }

  async openCompare(target: CompareTarget): Promise<void> {
    await vscode.commands.executeCommand('gitUi.openCompare', target);
  }

  async openSetup(): Promise<void> {
    await vscode.commands.executeCommand('gitUi.openSetup');
  }

  async saveFile(name: string, content: Buffer): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.find((candidate) => candidate.uri.scheme === 'file')?.uri;
    const target = await vscode.window.showSaveDialog({
      // Next to the project and not in it, where Git would show the file as a new one.
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, '..', name) } : {}),
      filters: { Patches: ['patch', 'diff'] },
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, content);
    void vscode.window.showInformationMessage(`Saved ${basename(target.fsPath)}. Anyone with the project can apply it.`);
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
      label: repository.name,
      description: repository.root,
      repository,
    }));
    const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Choose a repository' });
    return choice?.repository;
  }

  async initRepository(): Promise<void> {
    await vscode.commands.executeCommand('git.init');
  }

  async cloneRepository(): Promise<void> {
    await vscode.commands.executeCommand('git.clone');
  }

  showLog(): void {
    this.log.show();
  }

  async withProgress<T>(title: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      (_progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        return task(controller.signal);
      },
    );
  }
}
