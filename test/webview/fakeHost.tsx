import { act, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { HostClient } from '../../webview/src/lib/client';
import { ClientProvider } from '../../webview/src/lib/host';
import type { HostMessage, MethodName, Params, Result, ViewState, WebviewMessage } from '../../src/shared/protocol';
import type { OperationPlan, OperationRequest, RepoState } from '../../src/shared/types';
import { repoState } from '../helpers/state';

type Handlers = { [M in MethodName]?: (params: Params<M>) => Result<M> | Promise<Result<M>> };

/** Plays the extension host: answers requests, and records them for the test to check. */
export class FakeHost {
  readonly requests: { method: MethodName; params: unknown }[] = [];
  saved: unknown;
  private readonly events = new EventTarget();
  readonly client: HostClient;

  constructor(private readonly handlers: Handlers = {}) {
    const api = {
      postMessage: (message: WebviewMessage) => void this.answer(message),
      getState: () => this.saved,
      setState: (state: unknown) => (this.saved = state),
    };
    this.client = new HostClient(api, this.events as unknown as Window);
  }

  send(message: HostMessage) {
    this.events.dispatchEvent(new MessageEvent('message', { data: message }));
  }

  update(state: ViewState) {
    act(() => this.send({ kind: 'state', state }));
  }

  /** Parameters of every request to `method`, oldest first. */
  sent<M extends MethodName>(method: M): Params<M>[] {
    return this.requests.filter((request) => request.method === method).map((request) => request.params as Params<M>);
  }

  executed(): OperationRequest[] {
    return this.sent('execute').map(({ operation }) => operation);
  }

  private async answer({ id, method, params }: WebviewMessage) {
    this.requests.push({ method, params });
    const handler = this.handlers[method] as ((params: unknown) => unknown) | undefined;
    try {
      const result = handler ? await handler(params) : null;
      this.send({ kind: 'response', id, ok: true, result } as HostMessage);
    } catch (error) {
      const message = (error as Error).message;
      this.send({ kind: 'response', id, ok: false, error: { message, suggestion: 'Try again.' } });
    }
  }
}

export function plan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  return {
    title: 'Do it',
    summary: 'Does the thing.',
    steps: [{ args: ['status'], command: 'git status', explanation: 'Looks around.' }],
    risk: 'safe',
    warnings: [],
    undo: { available: true, note: 'You can undo this with one click.' },
    confirmLabel: 'Do it now',
    fingerprint: 'print-1',
    ...overrides,
  };
}

export function ready(repo: Partial<RepoState> = {}, mode: 'beginner' | 'expert' = 'beginner', repositoryCount = 1): ViewState {
  return { status: 'ready', repo: repoState(repo), mode, repositoryCount };
}

/** Plans everything without a preview, and succeeds. */
export const agreeable: Handlers = {
  plan: () => ({ ok: true, plan: plan(), needsConfirm: false }),
  execute: () => ({ status: 'done', message: 'Done.', undoable: true }),
};

export function show(ui: ReactNode, host: FakeHost) {
  const user = userEvent.setup();
  render(<ClientProvider client={host.client}>{ui}</ClientProvider>);
  return user;
}
