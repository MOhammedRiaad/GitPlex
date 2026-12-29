import * as vscode from 'vscode';
import { isObjectId, type Repository } from '../core/git/repository';
import type { Controller } from '../host/controller';

const SCHEME = 'gitplex-blob';
/** VS Code asks for the size and then for the content, so keep it for a moment. */
const CACHE_TTL_MS = 2_000;
const CACHE_MAX_ENTRIES = 16;
const CACHE_MAX_BYTES = 16 * 1024 * 1024;

interface BlobQuery {
  root: string;
  /** Empty for the staged version. Null for a file that doesn’t exist on this side. */
  revision: string | null;
}

interface CacheEntry {
  data: Uint8Array;
  expires: number;
}

function parseQuery(uri: vscode.Uri): BlobQuery | null {
  try {
    const parsed = JSON.parse(uri.query) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const { root, revision } = parsed;
    if (typeof root !== 'string' || root.length === 0 || root.includes('\0')) return null;
    if (revision !== null && revision !== '' && revision !== 'HEAD' && (typeof revision !== 'string' || !isObjectId(revision))) {
      return null;
    }
    return { root, revision };
  } catch {
    return null;
  }
}

function parseBlobPath(uri: vscode.Uri): string | null {
  const file = uri.path.startsWith('/') ? uri.path.slice(1) : uri.path;
  if (!file || file.includes('\0') || file.split(/[\\/]/).includes('..')) return null;
  return file;
}

/** Serves old versions of files to the diff editor. Bytes, not text, so images work too. */
export class BlobProvider implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;
  private readonly cache = new Map<string, CacheEntry>();
  private cachedBytes = 0;

  constructor(private readonly controller: Controller) {}

  static register(controller: Controller): vscode.Disposable {
    const provider = new BlobProvider(controller);
    const registration = vscode.workspace.registerFileSystemProvider(SCHEME, provider, {
      isReadonly: true,
      isCaseSensitive: true,
    });
    return vscode.Disposable.from(registration, provider);
  }

  static uri(repository: Repository, revision: string | null, path: string): vscode.Uri {
    const query: BlobQuery & { time?: number } = { root: repository.root, revision };
    // The staged version changes over time, so don't let the editor reuse an old copy.
    if (revision === '') query.time = Date.now();
    return vscode.Uri.from({ scheme: SCHEME, path: `/${path}`, query: JSON.stringify(query) });
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const query = parseQuery(uri);
    const file = parseBlobPath(uri);
    if (!query) throw vscode.FileSystemError.FileNotFound(uri);
    if (query.revision === null) return new Uint8Array();
    if (!file) throw vscode.FileSystemError.FileNotFound(uri);

    const key = uri.toString();
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expires > now) return hit.data;
    if (hit) this.evict(key);

    const repository = this.controller.repositoryAt(query.root);
    if (!repository) throw vscode.FileSystemError.Unavailable(uri);
    try {
      const data = await repository.blob(query.revision, file);
      // What’s staged and the last commit can change at any moment, and then the old content is wrong.
      if (isObjectId(query.revision)) this.remember(key, data, now + CACHE_TTL_MS);
      return data;
    } catch {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { byteLength } = await this.readFile(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: byteLength };
  }

  private remember(key: string, data: Uint8Array, expires: number): void {
    if (data.byteLength > CACHE_MAX_BYTES) return;
    while (this.cache.size >= CACHE_MAX_ENTRIES || this.cachedBytes + data.byteLength > CACHE_MAX_BYTES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.evict(oldest);
    }
    this.cache.set(key, { data, expires });
    this.cachedBytes += data.byteLength;
  }

  private evict(key: string): void {
    const entry = this.cache.get(key);
    if (!entry) return;
    this.cache.delete(key);
    this.cachedBytes -= entry.data.byteLength;
  }

  dispose(): void {
    this.cache.clear();
    this.cachedBytes = 0;
    this.emitter.dispose();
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
