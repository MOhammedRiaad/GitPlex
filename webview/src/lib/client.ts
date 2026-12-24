import type { HostMessage, MethodName, Params, Result, ViewState, WebviewMessage } from '../../../src/shared/protocol';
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

/** Talks to the extension host. */
export class HostClient {
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  private readonly stateListeners = new Set<(state: ViewState) => void>();
  private operationListener: ((operation: OperationRequest) => void) | null = null;
  /** An operation that arrived before the interface was ready for it. */
  private earlyOperation: OperationRequest | null = null;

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

  onOperation(listener: (operation: OperationRequest) => void): () => void {
    this.operationListener = listener;
    if (this.earlyOperation) {
      listener(this.earlyOperation);
      this.earlyOperation = null;
    }
    return () => {
      if (this.operationListener === listener) this.operationListener = null;
    };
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
        if (this.operationListener) this.operationListener(message.operation);
        else this.earlyOperation = message.operation;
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
