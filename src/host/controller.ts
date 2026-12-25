import { GitError } from '../core/git/errors';
import { Repository } from '../core/git/repository';
import type { GitRunner } from '../core/git/runner';
import { OperationService, type PreviewSetting } from '../core/operations/service';
import type { HostMessage, MethodName, Params, Result, ViewState } from '../shared/protocol';
import type { Mode, OperationRequest, OperationResult } from '../shared/types';
import { parseWebviewMessage } from './validate';

export interface HostSettings {
  mode: Mode;
  preview: PreviewSetting;
  maxFileSize: number;
}

/** What the controller needs from the editor. Lets it run without VS Code in tests. */
export interface Editor {
  settings(): HostSettings;
  setMode(mode: Mode): Promise<void>;
  /** Folders open in the window. */
  folders(): string[];
  openDiff(repository: Repository, params: Params<'openDiff'>): Promise<void>;
  openGraph(): Promise<void>;
  pickRepository(repositories: Repository[]): Promise<Repository | undefined>;
  initRepository(): Promise<void>;
  cloneRepository(): Promise<void>;
  showLog(): void;
  /** Shows progress for actions that use the network and can be cancelled. */
  withProgress<T>(title: string, task: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export type Post = (message: HostMessage) => void;

interface Session {
  repository: Repository;
  service: OperationService;
}

const NETWORK_ACTIONS: Partial<Record<OperationRequest['type'], string>> = {
  fetch: 'Fetching…',
  pull: 'Pulling…',
  push: 'Pushing…',
};

/** Holds the open repository and answers every view. */
export class Controller {
  private sessions: Session[] = [];
  private active: Session | null = null;
  private view: ViewState = { status: 'loading' };
  private readonly views = new Map<Post, { primary: boolean; ready: boolean }>();
  private pending: OperationRequest | null = null;
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private readonly repositoryListeners = new Set<(repository: Repository | null) => void>();

  constructor(
    private readonly runner: GitRunner,
    private readonly editor: Editor,
  ) {}

  get repository(): Repository | null {
    return this.active?.repository ?? null;
  }

  repositoryAt(root: string): Repository | null {
    return this.sessions.find((session) => session.repository.root === root)?.repository ?? null;
  }

  onRepositoryChange(listener: (repository: Repository | null) => void): void {
    this.repositoryListeners.add(listener);
  }

  /**
   * Connects a view. Returns a function that disconnects it. The primary view is the one that shows
   * actions started elsewhere, such as from the command palette.
   */
  connect(post: Post, options: { primary: boolean }): () => void {
    this.views.set(post, { ...options, ready: false });
    return () => this.views.delete(post);
  }

  /** Looks for repositories in the open folders and keeps the current one if it’s still there. */
  async discover(): Promise<void> {
    const found = new Map<string, Session>();
    let failure: GitError | null = null;
    for (const folder of this.editor.folders()) {
      try {
        const repository = await Repository.open(this.runner, folder);
        const known = this.sessions.find((session) => session.repository.root === repository.root);
        found.set(repository.root, known ?? this.createSession(repository));
      } catch (error) {
        if (!(error instanceof GitError)) throw error;
        if (error.kind !== 'not-a-repository') failure = error;
      }
    }
    this.sessions = [...found.values()];
    const current = this.sessions.find((session) => session === this.active);
    this.activate(current ?? this.sessions[0] ?? null);
    if (!this.active && failure) {
      this.publish({ status: 'error', message: failure.message, suggestion: failure.suggestion });
      return;
    }
    await this.refresh();
  }

  /** Reads the repository again and updates every view. Calls that overlap share one read. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        this.publish(await this.readState());
      } while (this.refreshAgain);
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  async selectRepository(): Promise<void> {
    const choice = await this.editor.pickRepository(this.sessions.map((session) => session.repository));
    const session = this.sessions.find((candidate) => candidate.repository === choice);
    if (!session) return;
    this.activate(session);
    await this.refresh();
  }

  /** Shows an action in the primary view, as soon as that view has loaded. */
  requestOperation(operation: OperationRequest): void {
    this.pending = operation;
    this.deliverPending();
  }

  private deliverPending(): void {
    const target = [...this.views].find(([, view]) => view.primary && view.ready)?.[0];
    if (!target || !this.pending) return;
    target({ kind: 'openOperation', operation: this.pending });
    this.pending = null;
  }

  /** Answers one message from a view. Unknown messages are ignored. */
  async receive(raw: unknown, post: Post): Promise<void> {
    const message = parseWebviewMessage(raw);
    if (!message) return;
    const { id, method, params } = message;
    try {
      post({ kind: 'response', id, ok: true, result: await this.handle(method, params) });
      const view = this.views.get(post);
      if (method === 'getState' && view) {
        view.ready = true;
        this.deliverPending();
      }
    } catch (error) {
      const suggestion = error instanceof GitError ? error.suggestion : undefined;
      const text = error instanceof Error ? error.message : 'Something went wrong.';
      post({ kind: 'response', id, ok: false, error: { message: text, ...(suggestion ? { suggestion } : {}) } });
    }
  }

  private async handle<M extends MethodName>(method: M, params: unknown): Promise<unknown> {
    const handlers: { [K in MethodName]: (params: Params<K>) => Promise<Result<K>> } = {
      getState: async () => this.view,
      getLog: ({ limit }) => this.session().repository.log(limit),
      getCommit: ({ oid }) => this.session().repository.commit(oid),
      getRecovery: () => this.session().service.recovery(),
      getRecoveryFiles: ({ entry }) => this.session().service.recoveryFiles(entry),
      plan: ({ operation }) => this.session().service.plan(operation, this.editor.settings()),
      execute: ({ operation, fingerprint }) => this.execute(operation, fingerprint),
      openDiff: async (target) => done(this.editor.openDiff(this.session().repository, target)),
      openGraph: () => done(this.editor.openGraph()),
      setMode: async ({ mode }) => {
        await this.editor.setMode(mode);
        return done(this.refresh());
      },
      selectRepository: () => done(this.selectRepository()),
      initRepository: async () => {
        await this.editor.initRepository();
        return done(this.discover());
      },
      cloneRepository: () => done(this.editor.cloneRepository()),
      showLog: async () => {
        this.editor.showLog();
        return null;
      },
    };
    return handlers[method](params as Params<M>);
  }

  private async execute(operation: OperationRequest, fingerprint: string): Promise<OperationResult> {
    const { service } = this.session();
    const title = NETWORK_ACTIONS[operation.type];
    const result = title
      ? await this.editor.withProgress(title, (signal) => service.execute(operation, fingerprint, signal))
      : await service.execute(operation, fingerprint);
    await this.refresh();
    return result;
  }

  private async readState(): Promise<ViewState> {
    const { active } = this;
    if (!active) return { status: 'none', hasFolder: this.editor.folders().length > 0 };
    try {
      return {
        status: 'ready',
        repo: await active.service.state(),
        mode: this.editor.settings().mode,
        repositoryCount: this.sessions.length,
      };
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      return { status: 'error', message: error.message, suggestion: error.suggestion };
    }
  }

  private createSession(repository: Repository): Session {
    return {
      repository,
      service: new OperationService(repository, { maxFileSize: () => this.editor.settings().maxFileSize }),
    };
  }

  private activate(session: Session | null): void {
    if (session === this.active) return;
    this.active = session;
    for (const listener of this.repositoryListeners) listener(session?.repository ?? null);
  }

  private session(): Session {
    if (!this.active) throw new Error('Open a Git repository first.');
    return this.active;
  }

  private publish(state: ViewState): void {
    this.view = state;
    for (const post of this.views.keys()) post({ kind: 'state', state });
  }
}

async function done(work: Promise<unknown>): Promise<null> {
  await work;
  return null;
}
