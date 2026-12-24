import * as vscode from 'vscode';
import type { Controller } from '../host/controller';
import type { Repository } from '../core/git/repository';

const SCHEME = 'git-ui-blob';

interface BlobQuery {
  root: string;
  /** Empty for the staged version. Null for a file that doesn’t exist on this side. */
  revision: string | null;
}

/** Serves old versions of files to the diff editor. Bytes, not text, so images work too. */
export class BlobProvider implements vscode.FileSystemProvider {
  readonly onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>().event;

  constructor(private readonly controller: Controller) {}

  static register(controller: Controller): vscode.Disposable {
    return vscode.workspace.registerFileSystemProvider(SCHEME, new BlobProvider(controller), {
      isReadonly: true,
      isCaseSensitive: true,
    });
  }

  static uri(repository: Repository, revision: string | null, path: string): vscode.Uri {
    const query: BlobQuery & { time?: number } = { root: repository.root, revision };
    // The staged version changes over time, so don't let the editor reuse an old copy.
    if (revision === '') query.time = Date.now();
    return vscode.Uri.from({ scheme: SCHEME, path: `/${path}`, query: JSON.stringify(query) });
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { root, revision } = JSON.parse(uri.query) as BlobQuery;
    if (revision === null) return new Uint8Array();
    const repository = this.controller.repositoryAt(root);
    if (!repository) throw vscode.FileSystemError.Unavailable(uri);
    try {
      return await repository.blob(revision, uri.path.slice(1));
    } catch {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { byteLength } = await this.readFile(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: byteLength };
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  readDirectory(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  createDirectory(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  writeFile(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  delete(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  rename(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
}
