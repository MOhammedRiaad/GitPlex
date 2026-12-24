import { describe, expect, it, vi } from 'vitest';
import { FakeHost, ready } from './fakeHost';

describe('HostClient', () => {
  it('matches answers to requests, whatever order they arrive in', async () => {
    const host = new FakeHost({
      getLog: async ({ limit }) => {
        await new Promise((resolve) => setTimeout(resolve, limit));
        return { commits: [], hasMore: limit === 20 };
      },
    });
    const [slow, fast] = await Promise.all([
      host.client.request('getLog', { limit: 20 }),
      host.client.request('getLog', { limit: 1 }),
    ]);
    expect([slow.hasMore, fast.hasMore]).toEqual([true, false]);
  });

  it('passes on errors with their suggestion', async () => {
    const host = new FakeHost({
      getState: () => {
        throw new Error('Broken');
      },
    });
    await expect(host.client.request('getState', {})).rejects.toMatchObject({ message: 'Broken', suggestion: 'Try again.' });
  });

  it('tells listeners about state and operations until they stop', () => {
    const host = new FakeHost();
    const onState = vi.fn();
    const onOperation = vi.fn();
    const stop = host.client.onState(onState);
    host.client.onOperation(onOperation);
    host.send({ kind: 'state', state: ready() });
    host.send({ kind: 'openOperation', operation: { type: 'undo' } });
    stop();
    host.send({ kind: 'state', state: ready() });
    expect(onState).toHaveBeenCalledTimes(1);
    expect(onOperation).toHaveBeenCalledWith({ type: 'undo' });
  });

  it('holds an operation until something listens, and delivers it once', () => {
    const host = new FakeHost();
    host.send({ kind: 'openOperation', operation: { type: 'undo' } });
    const [first, second] = [vi.fn(), vi.fn()];
    host.client.onOperation(first)();
    host.client.onOperation(second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('ignores messages it doesn’t know, and answers nobody waits for', () => {
    const host = new FakeHost();
    host.send(undefined as never);
    host.send({ kind: 'other' } as never);
    host.send({ kind: 'response', id: 99, ok: true, result: null });
  });

  it('keeps a draft, and survives odd saved data', () => {
    const host = new FakeHost();
    expect(host.client.loadDraft()).toBe('');
    host.client.saveDraft('half a message');
    expect(host.client.loadDraft()).toBe('half a message');
    host.saved = 'nonsense';
    expect(host.client.loadDraft()).toBe('');
  });
});
