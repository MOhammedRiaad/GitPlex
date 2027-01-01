import type { MenuTarget, ViewMenuAction } from '../../../src/shared/menu';
import type { GraphTarget, HostMessage, MethodName, Params, Result, ViewState, WebviewMessage } from '../../../src/shared/protocol';
import type { OperationRequest } from '../../../src/shared/types';

export interface HostApi {
  postMessage(message: WebviewMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export class HostError extends Error {
  constructor(
    message: string,
    readonly suggestion?: string,
  ) {
    super(message);
    this.name = 'HostError';
  }
}

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** Hands messages to one listener, and keeps the last one that arrives before anyone listens. */
class Inbox<T> {
  private listener: ((message: T) => void) | null = null;
  private early: { message: T } | null = null;

  listen(listener: (message: T) => void): () => void {
    this.listener = listener;
    if (this.early) listener(this.early.message);
    this.early = null;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  deliver(message: T): void {
    if (this.listener) this.listener(message);
    else this.early = { message };
  }
}

/** Talks to the extension host. */
export class HostClient {
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  private readonly showListener = new Inbox<GraphTarget>();
  private readonly operationListener = new Inbox<OperationRequest>();
  private readonly findListener = new Inbox<true>();
  private readonly actedListeners = new Set<() => void>();
  /** Nothing is kept for later, because a dialog that opens long after the click would surprise. */
  private readonly menuListeners = new Set<(action: ViewMenuAction, target: MenuTarget) => void>();
  private readonly stateListeners = new Set<(state: ViewState) => void>();
  private readonly onMessage: (event: Event) => void;
  private readonly events: Pick<Window, 'addEventListener'> & Partial<Pick<Window, 'removeEventListener'>>;

  constructor(
    private readonly api: HostApi,
    events: Pick<Window, 'addEventListener'> & Partial<Pick<Window, 'removeEventListener'>>,
  ) {
    this.events = events;
    this.onMessage = (event) => this.receive((event as MessageEvent<unknown>).data);
    events.addEventListener('message', this.onMessage);
  }

  dispose(): void {
    this.events.removeEventListener?.('message', this.onMessage);
    for (const waiting of this.waiting.values()) waiting.reject(new HostError('Connection closed.'));
    this.waiting.clear();
  }

  request<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as Waiting['resolve'], reject });
      try {
        this.api.postMessage({ kind: 'request', id, method, params } as WebviewMessage);
      } catch (error) {
        this.waiting.delete(id);
        reject(error instanceof Error ? error : new HostError('Could not reach the extension host.'));
      }
    });
  }

  onState(listener: (state: ViewState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Another view ran an action. */
  onActed(listener: () => void): () => void {
    this.actedListeners.add(listener);
    return () => this.actedListeners.delete(listener);
  }

  /** An entry of a menu, chosen in this view. */
  onMenu(listener: (action: ViewMenuAction, target: MenuTarget) => void): () => void {
    this.menuListeners.add(listener);
    return () => this.menuListeners.delete(listener);
  }

  onOperation(listener: (operation: OperationRequest) => void): () => void {
    return this.operationListener.listen(listener);
  }

  /** The list of actions, asked for elsewhere. */
  onFind(listener: () => void): () => void {
    return this.findListener.listen(listener);
  }

  /** Something to show in the graph, asked for elsewhere. */
  onShow(listener: (target: GraphTarget) => void): () => void {
    return this.showListener.listen(listener);
  }

  /** A value that survives the view being hidden and shown again, scoped by repository root when provided. */
  loadDraft(root?: string): string {
    const saved = this.api.getState();
    if (typeof saved !== 'object' || saved === null) return '';
    const record = saved as Record<string, unknown>;
    const drafts = Object.hasOwn(record, 'drafts') && typeof record['drafts'] === 'object' && record['drafts'] !== null
      ? (record['drafts'] as Record<string, unknown>)
      : null;
    if (root !== undefined) {
      if (drafts) {
        const value = Object.hasOwn(drafts, root) ? drafts[root] : undefined;
        return typeof value === 'string' ? value : '';
      }
      // Fall back to legacy unscoped draft only when no per-repo map exists yet.
      return Object.hasOwn(record, 'draft') && typeof record['draft'] === 'string' ? record['draft'] : '';
    }
    if (drafts) {
      const lastRoot = Object.hasOwn(record, 'lastRoot') && typeof record['lastRoot'] === 'string' ? record['lastRoot'] : '';
      const value = lastRoot && Object.hasOwn(drafts, lastRoot) ? drafts[lastRoot] : undefined;
      return typeof value === 'string' ? value : '';
    }
    return Object.hasOwn(record, 'draft') && typeof record['draft'] === 'string' ? record['draft'] : '';
  }

  saveDraft(draft: string, root?: string): void {
    if (root === undefined) {
      this.api.setState({ draft });
      return;
    }
    const saved = this.api.getState();
    const existing =
      typeof saved === 'object' && saved !== null && Object.hasOwn(saved, 'drafts') && typeof (saved as Record<string, unknown>)['drafts'] === 'object' && (saved as Record<string, unknown>)['drafts'] !== null
        ? { ...((saved as Record<string, unknown>)['drafts'] as Record<string, string>) }
        : {};
    if (draft === '') delete existing[root];
    else existing[root] = draft.slice(0, 100_000);
    this.api.setState({ drafts: existing, lastRoot: root });
  }

  private receive(raw: unknown): void {
    if (typeof raw !== 'object' || raw === null || !('kind' in raw)) return;
    const message = raw as HostMessage;
    switch (message.kind) {
      case 'state':
        if (typeof message.state === 'object' && message.state !== null && 'status' in message.state) {
          for (const listener of this.stateListeners) listener(message.state);
        }
        break;
      case 'openOperation':
        if (typeof message.operation === 'object' && message.operation !== null) {
          this.operationListener.deliver(message.operation);
        }
        break;
      case 'findAction':
        this.findListener.deliver(true);
        break;
      case 'menu':
        if (typeof message.action === 'string' && typeof message.target === 'object' && message.target !== null) {
          for (const listener of this.menuListeners) listener(message.action, message.target);
        }
        break;
      case 'acted':
        for (const listener of this.actedListeners) listener();
        break;
      case 'show':
        if (typeof message.target === 'object' && message.target !== null) {
          this.showListener.deliver(message.target);
        }
        break;
      case 'response': {
        const waiting = this.waiting.get(message.id);
        if (!waiting) break;
        this.waiting.delete(message.id);
        if (message.ok) {
          waiting.resolve(message.result);
        } else {
          const err = message.error as { message?: unknown; suggestion?: unknown } | null | undefined;
          waiting.reject(
            new HostError(
              typeof err?.message === 'string' ? err.message : 'Something went wrong.',
              typeof err?.suggestion === 'string' ? err.suggestion : undefined,
            ),
          );
        }
        break;
      }
    }
  }
}
