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
  private readonly actedListeners = new Set<() => void>();
  private readonly stateListeners = new Set<(state: ViewState) => void>();

  constructor(
    private readonly api: HostApi,
    events: Pick<Window, 'addEventListener'>,
  ) {
    events.addEventListener('message', (event) => this.receive((event as MessageEvent<HostMessage>).data));
  }

  request<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as Waiting['resolve'], reject });
      this.api.postMessage({ kind: 'request', id, method, params } as WebviewMessage);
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

  onOperation(listener: (operation: OperationRequest) => void): () => void {
    return this.operationListener.listen(listener);
  }

  /** Something to show in the graph, asked for elsewhere. */
  onShow(listener: (target: GraphTarget) => void): () => void {
    return this.showListener.listen(listener);
  }

  /** A value that survives the view being hidden and shown again. */
  loadDraft(): string {
    const saved = this.api.getState();
    return typeof saved === 'object' && saved !== null && 'draft' in saved ? String(saved.draft) : '';
  }

  saveDraft(draft: string): void {
    this.api.setState({ draft });
  }

  private receive(message: HostMessage): void {
    switch (message?.kind) {
      case 'state':
        for (const listener of this.stateListeners) listener(message.state);
        break;
      case 'openOperation':
        this.operationListener.deliver(message.operation);
        break;
      case 'acted':
        for (const listener of this.actedListeners) listener();
        break;
      case 'show':
        this.showListener.deliver(message.target);
        break;
      case 'response': {
        const waiting = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.ok) waiting?.resolve(message.result);
        else waiting?.reject(new HostError(message.error.message, message.error.suggestion));
        break;
      }
    }
  }
}
