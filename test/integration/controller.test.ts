import { describe, expect, it, vi } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { Controller, type Editor, type HostSettings } from '../../src/host/controller';
import type { HostMessage, MethodName, ViewState } from '../../src/shared/protocol';
import type { PlanResult } from '../../src/shared/types';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

function fakeEditor(folders: string[]) {
  const settings: HostSettings = { mode: 'beginner', preview: 'auto', maxFileSize: 1e6 };
  return {
    settings: () => settings,
    setMode: vi.fn(async (mode) => void (settings.mode = mode)),
    folders: () => folders,
    openDiff: vi.fn(async () => undefined),
    openGraph: vi.fn(async () => undefined),
    pickRepository: vi.fn(async (repositories) => repositories.at(-1)),
    initRepository: vi.fn(async () => undefined),
    cloneRepository: vi.fn(async () => undefined),
    showLog: vi.fn(),
    withProgress: vi.fn((_title, task) => task(new AbortController().signal)),
  } satisfies Editor;
}

function start(folders: string[], runner = new GitRunner()) {
  const editor = fakeEditor(folders);
  const controller = new Controller(runner, editor);
  const messages: HostMessage[] = [];
  const post = (message: HostMessage) => void messages.push(message);
  const disconnect = controller.connect(post, { primary: true });
  let id = 0;
  const ask = async (method: MethodName, params: unknown = {}) => {
    await controller.receive({ kind: 'request', id: ++id, method, params }, post);
    const answer = messages.find((message) => message.kind === 'response' && message.id === id);
    if (answer?.kind !== 'response') throw new Error('No answer');
    return answer;
  };
  const lastState = () =>
    messages.flatMap((message) => (message.kind === 'state' ? [message.state] : [])).at(-1) as ViewState;
  return { editor, controller, messages, post, disconnect, ask, lastState };
}

describe('finding repositories', () => {
  it('distinguishes no folder, no repository and no Git', async () => {
    const none = start([]);
    await none.controller.discover();
    expect(none.lastState()).toEqual({ status: 'none', hasFolder: false });

    const folder = await temporaryFolder();
    const untracked = start([folder]);
    await untracked.controller.discover();
    expect(untracked.lastState()).toEqual({ status: 'none', hasFolder: true });

    const missing = start([folder], new GitRunner({ gitPath: 'no-such-git' }));
    await missing.controller.discover();
    expect(missing.lastState()).toMatchObject({ status: 'error', message: expect.stringContaining('Git wasn’t found') });
  });

  it('keeps the chosen repository, and tells listeners when it changes', async () => {
    const [first, second] = [await TestRepo.create(), await TestRepo.create()];
    const { controller, ask, lastState } = start([first.root, second.root]);
    const listener = vi.fn();
    controller.onRepositoryChange(listener);
    await controller.discover();
    expect(lastState()).toMatchObject({ status: 'ready', repositoryCount: 2 });
    await ask('selectRepository');
    const chosen = controller.repository;
    await controller.discover();
    expect(controller.repository).toBe(chosen);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(controller.repositoryAt(chosen!.root)).toBe(chosen);
    expect(controller.repositoryAt('/nowhere')).toBeNull();
  });

  it('looks again after starting a repository', async () => {
    const folder = await temporaryFolder();
    const { editor, ask, controller, lastState } = start([folder]);
    editor.initRepository.mockImplementation(async () => void (await new GitRunner().run(folder, ['init', '--quiet'])));
    await controller.discover();
    await ask('initRepository');
    expect(lastState()).toMatchObject({ status: 'ready', repo: { head: { oid: null } } });
  });
});

describe('answering a view', () => {
  it('plans, runs and reports the new state', async () => {
    const test = await TestRepo.create();
    const { controller, ask, lastState, editor } = start([test.root]);
    await controller.discover();
    const operation = { type: 'createBranch', name: 'x', checkout: true };
    const planned = await ask('plan', { operation });
    const result = (planned.ok && planned.result) as PlanResult;
    expect(result).toMatchObject({ ok: true, needsConfirm: true });
    const executed = await ask('execute', { operation, fingerprint: result.ok ? result.plan.fingerprint : '' });
    expect(executed).toMatchObject({ ok: true, result: { status: 'done', undoable: true } });
    expect(lastState()).toMatchObject({ repo: { head: { branch: 'x' }, undo: { label: 'Create branch x' } } });
    expect(editor.withProgress).not.toHaveBeenCalled();
  });

  it('shows progress for actions that use the network', async () => {
    const { local } = await TestRepo.withRemote();
    const { controller, ask, editor } = start([local.root]);
    await controller.discover();
    const operation = { type: 'fetch', prune: false };
    const planned = await ask('plan', { operation });
    const result = (planned.ok && planned.result) as PlanResult;
    await ask('execute', { operation, fingerprint: result.ok ? result.plan.fingerprint : '' });
    expect(editor.withProgress).toHaveBeenCalledWith('Fetching…', expect.any(Function));
  });

  it('serves history, commits and editor actions', async () => {
    const test = await TestRepo.create();
    const { controller, ask, editor, lastState } = start([test.root]);
    await controller.discover();
    const oid = await test.git('rev-parse', 'HEAD');
    expect(await ask('getLog', { limit: 5 })).toMatchObject({ result: { commits: [{ oid }], hasMore: false } });
    expect(await ask('getCommit', { oid })).toMatchObject({ result: { subject: 'Initial commit' } });
    await Promise.all(['openGraph', 'showLog', 'cloneRepository'].map((method) => ask(method as MethodName).catch(() => 0)));
    await ask('openDiff', { path: 'README.md', side: 'unstaged' });
    await ask('setMode', { mode: 'expert' });
    for (const method of ['openGraph', 'showLog', 'cloneRepository', 'openDiff'] as const) {
      expect(editor[method]).toHaveBeenCalledTimes(1);
    }
    expect(lastState()).toMatchObject({ mode: 'expert' });
  });

  it('answers with an error instead of failing', async () => {
    const { controller, ask, messages, post } = start([]);
    await controller.discover();
    expect(await ask('getLog', { limit: 5 })).toMatchObject({ ok: false, error: { message: 'Open a Git repository first.' } });
    const count = messages.length;
    await controller.receive({ kind: 'request', id: 5, method: 'format', params: {} }, post);
    expect(messages).toHaveLength(count);
  });

  it('delivers actions from elsewhere once, when the main view has loaded', async () => {
    const { controller, ask, messages } = start([]);
    const other: HostMessage[] = [];
    controller.connect((message) => void other.push(message), { primary: false });
    const opened = () => messages.filter((message) => message.kind === 'openOperation');
    controller.requestOperation({ type: 'undo' });
    expect(opened()).toHaveLength(0);
    await ask('getState');
    expect(opened()).toHaveLength(1);
    controller.requestOperation({ type: 'redo' });
    expect(opened()).toHaveLength(2);
    expect(other).toEqual([]);
  });

  it('stops talking to a closed view', async () => {
    const { controller, disconnect, messages } = start([]);
    disconnect();
    await controller.discover();
    expect(messages).toEqual([]);
  });

  it('shares one read between refreshes that overlap', async () => {
    const test = await TestRepo.create();
    const { controller, messages } = start([test.root]);
    await controller.discover();
    messages.length = 0;
    await Promise.all([controller.refresh(), controller.refresh(), controller.refresh()]);
    expect(messages).toHaveLength(2);
  });

  it('reports a repository that disappeared', async () => {
    const test = await TestRepo.create();
    const { controller, lastState } = start([test.root]);
    await controller.discover();
    await test.remove('.git');
    await controller.refresh();
    expect(lastState()).toMatchObject({ status: 'error' });
  });
});
