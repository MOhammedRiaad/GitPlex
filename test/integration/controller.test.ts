import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { Controller, type Editor, type HostSettings } from '../../src/host/controller';
import type { HostMessage, MethodName, ViewState } from '../../src/shared/protocol';
import type { PlanResult } from '../../src/shared/types';
import { repoWithSubmodule } from '../helpers/special';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

function fakeEditor(folders: string[]) {
  const settings: HostSettings = { mode: 'beginner', preview: 'auto', maxFileSize: 1e6 };
  return {
    settings: () => settings,
    setMode: vi.fn(async (mode) => void (settings.mode = mode)),
    folders: () => folders,
    openDiff: vi.fn(async () => undefined),
    openGraph: vi.fn(async () => undefined),
    openSetup: vi.fn(async () => undefined),
    openWebsite: vi.fn(async (_url: string) => undefined),
    copyText: vi.fn(async (_text: string) => undefined),
    offerSettings: vi.fn(),
    openFile: vi.fn(async () => undefined),
    openLines: vi.fn(async () => undefined),
    openBlame: vi.fn(async () => undefined),
    openConflict: vi.fn(async () => undefined),
    openCompare: vi.fn(async () => undefined),
    openSearch: vi.fn(async () => undefined),
    openActivity: vi.fn(async () => undefined),
    openVersion: vi.fn(async () => undefined),
    openFolder: vi.fn(async () => undefined),
    saveFile: vi.fn(async () => undefined),
    pickArchive: vi.fn(async (): Promise<string | undefined> => undefined),
    showSaved: vi.fn(),
    pickBackupTarget: vi.fn(async () => undefined as string | undefined),
    pickBackup: vi.fn(async () => undefined as { file: string; parent: string } | undefined),
    pickPatch: vi.fn(async (): Promise<string | undefined> => undefined),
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
    const number = ++id;
    await controller.receive({ kind: 'request', id: number, method, params }, post);
    const answer = messages.find((message) => message.kind === 'response' && message.id === number);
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

describe('keeping views up to date', () => {
  it('reads nothing while no view is open, and catches up when one opens', async () => {
    const test = await TestRepo.create();
    const { controller, messages, disconnect } = start([test.root]);
    disconnect();
    await controller.discover();
    expect(controller.hasViews).toBe(false);
    expect(messages).toEqual([]);
    const later: HostMessage[] = [];
    controller.connect((message) => void later.push(message), { primary: true });
    await expect.poll(() => later.at(-1), { timeout: 10_000 }).toMatchObject({ kind: 'state', state: { status: 'ready' } });
  });

  it('shares one search for repositories, and searches again for a call that came in between', async () => {
    const test = await TestRepo.create();
    const { controller, editor } = start([test.root]);
    const folders = vi.spyOn(editor, 'folders');
    await Promise.all([controller.discover(), controller.discover(), controller.discover()]);
    expect(folders).toHaveBeenCalledTimes(2);
  });

  it('reads the repository again after an action that broke off', async () => {
    const { local } = await TestRepo.withRemote();
    const { controller, ask, editor, lastState } = start([local.root]);
    await controller.discover();
    const operation = { type: 'fetch', prune: false };
    const planned = await ask('plan', { operation });
    const result = (planned.ok && planned.result) as PlanResult;
    editor.withProgress.mockImplementationOnce(async () => {
      expect(controller.isExecuting).toBe(true);
      await local.write('new.txt', 'n');
      throw new Error('It broke.');
    });
    const answer = await ask('execute', { operation, fingerprint: result.ok ? result.plan.fingerprint : '' });
    expect(answer).toMatchObject({ ok: false, error: { message: 'It broke.' } });
    expect(controller.isExecuting).toBe(false);
    expect(lastState()).toMatchObject({ repo: { unstaged: [{ path: 'new.txt' }] } });
  });

  it('answers a tab about its own repository, whichever one is active', async () => {
    const [first, second] = [await TestRepo.create(), await TestRepo.create()];
    const own = await second.commitFile('second.txt', 'x\n', 'Only in the second');
    const { controller } = start([first.root, second.root]);
    await controller.discover();
    const answers: HostMessage[] = [];
    const post = (message: HostMessage) => void answers.push(message);
    controller.connect(post, { primary: false, root: second.repo.root });
    await controller.receive({ kind: 'request', id: 1, method: 'getCommit', params: { oid: own } }, post);
    expect(answers.at(-1)).toMatchObject({ ok: true, result: { subject: 'Only in the second' } });
    controller.connect(post, { primary: false, root: '/closed' });
    await controller.receive({ kind: 'request', id: 2, method: 'getCommit', params: { oid: own } }, post);
    expect(answers.at(-1)).toMatchObject({ ok: false, error: { message: expect.stringContaining('no longer open') } });
  });

  it('lets go of everything when it’s closed', async () => {
    const test = await TestRepo.create();
    const { controller, messages } = start([test.root]);
    await controller.discover();
    const before = messages.length;
    controller.dispose();
    await controller.refresh();
    expect(messages).toHaveLength(before);
    expect(controller.hasViews).toBe(false);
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

  it('tells the other views that an action ran, but not when it didn’t', async () => {
    const test = await TestRepo.create();
    const { controller, ask, messages } = start([test.root]);
    const other: HostMessage[] = [];
    controller.connect((message) => void other.push(message), { primary: false, graph: true });
    await controller.discover();
    const operation = { type: 'createBranch', name: 'x', checkout: false };
    const acted = (list: HostMessage[]) => list.filter((message) => message.kind === 'acted').length;
    expect(await ask('execute', { operation, fingerprint: 'old' })).toMatchObject({ result: { status: 'changed' } });
    expect(acted(other)).toBe(0);
    const planned = await ask('plan', { operation });
    const result = (planned.ok && planned.result) as PlanResult;
    await ask('execute', { operation, fingerprint: result.ok ? result.plan.fingerprint : '' });
    expect([acted(other), acted(messages)]).toEqual([1, 0]);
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

  it('shows progress for a deleted tag only when the remote takes part', async () => {
    const { local } = await TestRepo.withRemote();
    const { controller, ask, editor } = start([local.root]);
    await local.git('tag', 'one');
    await local.git('tag', 'two');
    await local.git('push', '--quiet', 'origin', 'one');
    await controller.discover();
    for (const operation of [
      { type: 'deleteTag', tag: 'two' },
      { type: 'deleteTag', tag: 'one', onRemote: true },
    ]) {
      const planned = await ask('plan', { operation });
      const result = (planned.ok && planned.result) as PlanResult;
      const done = await ask('execute', { operation, fingerprint: result.ok ? result.plan.fingerprint : '' });
      expect(done).toMatchObject({ result: { status: 'done' } });
    }
    expect(editor.withProgress.mock.calls.map(([title]) => title)).toEqual(['Deleting the tag…']);
    expect(await local.git('ls-remote', '--tags', 'origin')).toBe('');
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

  it('opens the list of actions once, when the main view shows a repository', async () => {
    const test = await TestRepo.create();
    const { controller, ask, messages } = start([test.root]);
    const other: HostMessage[] = [];
    controller.connect((message) => void other.push(message), { primary: false });
    const asked = () => messages.filter((message) => message.kind === 'findAction');
    controller.requestFind();
    expect(asked()).toHaveLength(0);
    await ask('getState');
    // Still looking for the repository, so it waits.
    expect(asked()).toHaveLength(0);
    await controller.discover();
    expect(asked()).toHaveLength(1);
    await controller.refresh();
    expect(asked()).toHaveLength(1);
    controller.requestFind();
    expect(asked()).toHaveLength(2);
    expect(other.filter((message) => message.kind === 'findAction')).toEqual([]);
  });

  it('forgets the list of actions without a repository, so that it doesn’t open later', async () => {
    const folder = await temporaryFolder();
    const { controller, ask, messages } = start([folder]);
    await controller.discover();
    await ask('getState');
    controller.requestFind();
    await new GitRunner().run(folder, ['init', '--quiet']);
    await controller.discover();
    expect(messages.filter((message) => message.kind === 'findAction')).toEqual([]);
  });

  it('builds the address of a page itself, and opens or copies it', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('remote', 'set-url', 'origin', 'https://ada:secret@github.com/Team/App.git');
    const { controller, ask, editor } = start([local.root]);
    await controller.discover();
    await ask('openWebsite', { target: { kind: 'project' } });
    expect(editor.openWebsite).toHaveBeenLastCalledWith('https://github.com/Team/App');
    const commit = await local.git('rev-parse', 'HEAD');
    await ask('copyLink', { target: { kind: 'commit', commit } });
    expect(editor.copyText).toHaveBeenLastCalledWith(`https://github.com/Team/App/commit/${commit}`);
    expect(await ask('getWebsite')).toMatchObject({ result: { available: true, name: 'GitHub', request: null } });
    expect(await ask('openWebsite', { target: { kind: 'branch', ref: 'refs/heads/gone' } })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('isn’t on a remote yet'), suggestion: 'Push it first, then try again.' },
    });
  });

  it('offers the setting for a server it doesn’t know, and then uses it', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('remote', 'set-url', 'origin', 'git@git.example.com:team/app.git');
    const { controller, ask, editor } = start([local.root]);
    await controller.discover();
    expect(await ask('openWebsite', { target: { kind: 'project' } })).toMatchObject({ ok: true });
    expect(editor.openWebsite).not.toHaveBeenCalled();
    expect(editor.offerSettings).toHaveBeenCalledWith(expect.stringContaining('git.example.com'), 'gitplex.websites');
    Object.assign(editor.settings(), { websites: { 'git.example.com': 'gitlab' } });
    await ask('openWebsite', { target: { kind: 'project' } });
    expect(editor.openWebsite).toHaveBeenLastCalledWith('https://git.example.com/team/app');
  });

  it('links a file on disk at the commit that’s checked out', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('remote', 'set-url', 'origin', 'https://github.com/team/app.git');
    const commit = await local.git('rev-parse', 'HEAD');
    const { controller, editor } = start([local.root]);
    await controller.discover();
    await controller.linkToFile(join(local.root, 'README.md'), 'copy', { from: 1, to: 1 });
    expect(editor.copyText).toHaveBeenLastCalledWith(`https://github.com/team/app/blob/${commit}/README.md?plain=1#L1`);
    await controller.linkToFile(join(local.root, 'README.md'), 'open');
    expect(editor.openWebsite).toHaveBeenLastCalledWith(`https://github.com/team/app/blob/${commit}/README.md`);
    await expect(controller.linkToFile(join(local.root, '..', 'outside.txt'), 'open')).rejects.toThrow('isn’t part of an open Git repository');
  });

  it('finds the repository of a file when the way to it leads through a link', async () => {
    const test = await TestRepo.create();
    const link = join(test.root, '..', 'link');
    await symlink(test.root, link, 'junction');
    const { controller, lastState } = start([link]);
    await controller.discover();
    const graph: HostMessage[] = [];
    const post = (message: HostMessage) => void graph.push(message);
    controller.connect(post, { primary: false, graph: true });
    await controller.receive({ kind: 'request', id: 1, method: 'getState', params: {} }, post);
    expect(lastState()).toMatchObject({ repo: { root: test.repo.root } });
    // Also one that isn’t there anymore, in a folder that isn’t either.
    for (const path of ['dir/a.txt', 'gone/for/good.txt']) {
      await controller.showFileHistory(join(link, path));
      expect(graph.at(-1)).toEqual({ kind: 'show', target: { file: path } });
    }
    await expect(controller.showFileHistory(link)).rejects.toThrow('isn’t part');
    await expect(controller.showFileHistory(join(link, '..', 'other.txt'))).rejects.toThrow('isn’t part');
  });

  it('hands something to show to the graph, once it has loaded', async () => {
    const [test, second] = [await TestRepo.create(), await TestRepo.create()];
    const { controller, ask, messages, editor, lastState } = start([test.root, second.root]);
    await controller.discover();
    const graph: HostMessage[] = [];
    const post = (message: HostMessage) => void graph.push(message);
    controller.connect(post, { primary: false, graph: true });
    const shown = () => graph.flatMap((message) => (message.kind === 'show' ? [message.target] : []));

    const oid = await test.git('rev-parse', 'HEAD');
    await ask('openGraph', { target: { commit: oid } });
    expect(editor.openGraph).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual([]);
    await controller.receive({ kind: 'request', id: 1, method: 'getState', params: {} }, post);
    expect(shown()).toEqual([{ commit: oid }]);
    expect(messages.filter((message) => message.kind === 'show')).toEqual([]);

    // A file from the other repository switches to that one.
    await controller.showFileHistory(join(second.root, 'dir', 'a.txt'));
    expect(lastState()).toMatchObject({ repo: { root: second.repo.root } });
    expect(shown().at(-1)).toEqual({ file: 'dir/a.txt' });
    await expect(controller.showFileHistory(join(test.root, '..', 'other.txt'))).rejects.toThrow('isn’t part');
  });

  it('shows who changed a file in the repository it belongs to', async () => {
    const [first, second] = [await TestRepo.create(), await TestRepo.create()];
    const { controller, ask, editor, lastState } = start([first.root, second.root]);
    await controller.discover();
    await controller.showBlame(join(second.root, 'README.md'));
    expect(lastState()).toMatchObject({ repo: { root: second.repo.root } });
    expect(editor.openBlame).toHaveBeenCalledWith({ root: second.repo.root, path: 'README.md' });
    await expect(controller.showBlame(join(first.root, '..', 'other.txt'))).rejects.toThrow('isn’t part');
    expect(editor.openBlame).toHaveBeenCalledTimes(1);

    const commit = await second.git('rev-parse', 'HEAD');
    expect(await ask('getBlame', { path: 'README.md', commit: null })).toMatchObject({
      result: { status: 'lines', blocks: [{ commit, first: 1 }] },
    });
    const lines = { path: 'README.md', commit, from: 1, to: 1 };
    expect(await ask('getLineHistory', { lines })).toMatchObject({ result: { commits: [{ oid: commit }], hasMore: false } });
  });

  it('serves searches, lines and folders', async () => {
    const test = await TestRepo.create();
    const { controller, ask, editor } = start([test.root]);
    await controller.discover();
    await test.write('README.md', 'hello\nmore\n');
    expect(await ask('getFileDiff', { path: 'README.md', side: 'unstaged' })).toMatchObject({
      result: { status: 'lines', hunks: [{ lines: { length: 2 } }] },
    });
    await ask('openLines', { path: 'README.md', side: 'unstaged' });
    expect(editor.openLines).toHaveBeenCalledWith({ root: test.repo.root, path: 'README.md', side: 'unstaged' });

    // The second search replaces the first one.
    const [first, second] = await Promise.all([
      ask('searchHistory', { kind: 'text', query: 'hello' }),
      ask('searchHistory', { kind: 'file', query: 'README.md' }),
    ]);
    expect(first).toMatchObject({ ok: false, error: { message: 'Cancelled.' } });
    expect(second).toMatchObject({ ok: true, result: { commits: [{ subject: 'Initial commit' }] } });

    await test.git('branch', 'side');
    await test.performOk({ type: 'addWorktree', branch: 'side', create: false, folder: '' });
    const { path } = (await test.service.state()).worktrees[1]!;
    await ask('openWorktree', { path });
    expect(editor.openFolder).toHaveBeenCalledWith(path);
    expect(await ask('openWorktree', { path: join(path, '..') })).toMatchObject({ ok: false });
    expect(editor.openFolder).toHaveBeenCalledTimes(1);
  });

  it('serves conflicts, comparisons and older commits', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const { controller, ask, editor } = start([test.root]);
    await controller.discover();
    const { root } = test.repo;
    const versions = { left: 'refs/heads/main', right: 'refs/heads/other' };
    expect(await ask('getComparison', { ...versions, whole: false })).toMatchObject({
      result: { onlyRight: { total: 1 }, files: [{ path: 'shared.txt', kind: 'modified' }] },
    });
    await ask('openCompare', versions);
    expect(editor.openCompare).toHaveBeenLastCalledWith({ root, ...versions });
    await controller.showCompare();
    expect(editor.openCompare).toHaveBeenLastCalledWith({ root, left: versions.left, right: versions.left });
    await controller.showSearch();
    expect(editor.openSearch).toHaveBeenLastCalledWith({ root, version: 'refs/heads/main' });
    const head = await test.git('rev-parse', 'HEAD');
    await ask('openActivity');
    expect(editor.openActivity).toHaveBeenCalled();
    expect(await ask('getActivity', { period: 'all', ref: 'refs/heads/other' })).toMatchObject({ result: { commits: 3 } });
    await test.git('notes', 'add', '-m', 'seen', head);
    expect(await ask('getNotedCommits')).toMatchObject({ result: [head] });
    expect(await ask('getCommit', { oid: head })).toMatchObject({ result: { note: 'seen\n' } });
    await ask('openSearch', { version: head });
    expect(editor.openSearch).toHaveBeenLastCalledWith({ root, version: head });
    expect(await ask('searchFiles', { version: head, query: 'ours', matchCase: true, pattern: false })).toMatchObject({ result: { files: [{ path: 'shared.txt' }] } });
    await ask('openVersion', { commit: head, path: 'shared.txt', line: 1 });
    expect(editor.openVersion).toHaveBeenLastCalledWith(expect.objectContaining({ root }), head, 'shared.txt', 1);
    expect(await ask('getWhereabouts', { oid: head })).toMatchObject({ result: { branches: [{ name: 'main', state: 'has' }, { name: 'other', state: 'no' }] } });
    expect(await ask('getReleaseNotes', { left: 'refs/heads/other', right: 'refs/heads/main' })).toMatchObject({ result: { groups: [{ items: [{ text: 'Ours' }] }] } });
    await test.git('tag', 'v1', 'HEAD~1');
    expect(await ask('openWhatsNew', { tag: 'v1' })).toMatchObject({ error: { message: 'v1 is the first version, so there’s no older one to compare it with.' } });
    await test.git('tag', 'v2');
    await ask('openWhatsNew', { tag: 'v2' });
    expect(editor.openCompare).toHaveBeenLastCalledWith({ root, left: 'refs/tags/v1', right: 'refs/tags/v2', notes: true });
    expect(await ask('openWhatsNew', { tag: 'v3' })).toMatchObject({ error: { message: 'The tag “v3” doesn’t exist anymore.' } });
    await test.git('tag', '--delete', 'v1', 'v2');
    expect(await ask('getOlderCommits')).toMatchObject({ result: { commits: { length: 3 }, suggested: null } });
    expect(await ask('getEditableCommits')).toMatchObject({ result: { commits: { length: 3 }, stop: null } });
    expect(await ask('getFinishedBranches')).toMatchObject({ result: { main: 'main', branches: [], others: 1 } });
    await test.write('new.txt', '1\n');
    await test.git('stash', 'push', '--quiet', '--include-untracked');
    const stash = await test.git('rev-parse', 'stash@{0}');
    expect(await ask('getStashedFiles', { stash })).toMatchObject({ result: [{ path: 'new.txt', kind: 'untracked' }] });
    expect(await ask('getDeletedFiles', { query: '' })).toMatchObject({ result: { files: [], more: false } });
    expect(await ask('getIdentity')).toMatchObject({ result: { name: 'Test User', email: 'test@example.com' } });

    await test.perform({ type: 'merge', source: 'other', strategy: 'auto' });
    expect(await ask('getConflict', { path: 'shared.txt' })).toMatchObject({
      result: { status: 'places', places: [{ ours: ['ours'], theirs: ['theirs'] }] },
    });
    await ask('openConflict', { path: 'shared.txt' });
    expect(editor.openConflict).toHaveBeenCalledWith({ root, path: 'shared.txt' });
  });

  it('plans to ignore files and to apply patches, and saves patches', async () => {
    const test = await TestRepo.create();
    await test.write('logs/a.log', '1\n');
    const { controller, ask, editor, messages } = start([test.root]);
    await controller.discover();
    await ask('getState');
    const opened = () => messages.flatMap((message) => (message.kind === 'openOperation' ? [message.operation] : [])).at(-1);
    await controller.startIgnoring(join(test.root, 'logs'), true);
    expect(opened()).toEqual({ type: 'ignore', path: 'logs/', pattern: '/logs/', shared: true });
    await controller.startIgnoring(join(test.root, 'logs', 'a.log'), false);
    expect(opened()).toEqual({ type: 'ignore', path: 'logs/a.log', pattern: '/logs/a.log', shared: true });
    await controller.startIgnoring(join(test.root, '..env'), false);
    expect(opened()).toEqual({ type: 'ignore', path: '..env', pattern: '/..env', shared: true });
    await expect(controller.startIgnoring(join(test.root, '..', 'x'), false)).rejects.toThrow('isn’t part of');

    const last = await test.commitFile('a.txt', 'a\n', 'Add a');
    await ask('savePatch', { source: { last, after: null } });
    expect(editor.saveFile).toHaveBeenCalledWith('add-a.patch', expect.any(Buffer), test.repo.root);
    expect(await ask('savePatch', { source: { staged: true } })).toMatchObject({ ok: false, error: { message: expect.stringContaining('Nothing is staged') } });

    const before = messages.length;
    await ask('choosePatch');
    expect(messages.slice(before).some((message) => message.kind === 'openOperation')).toBe(false);
    const file = join(await temporaryFolder(), 'a.patch');
    await writeFile(file, (editor.saveFile.mock.calls[0] as unknown as [string, Buffer])[1]);
    editor.pickPatch.mockResolvedValueOnce(file);
    await ask('choosePatch');
    expect(opened()).toEqual({ type: 'applyPatch', file, as: 'commits' });
    await writeFile(file, 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-hello\n+bye\n');
    await controller.startPatch(file);
    expect(opened()).toEqual({ type: 'applyPatch', file, as: 'changes' });
  });

  it('saves a backup, and opens it as a new project', async () => {
    const test = await TestRepo.create();
    const { controller, ask, editor } = start([test.root]);
    await controller.discover();
    // Closing the dialogs is fine.
    expect(await ask('saveBackup')).toMatchObject({ ok: true });
    expect(await ask('openBackup')).toMatchObject({ ok: true });
    expect(editor.showSaved).not.toHaveBeenCalled();
    const parent = await temporaryFolder();
    const file = join(parent, 'mine.bundle');
    editor.pickBackupTarget.mockResolvedValue(file);
    editor.withProgress.mockImplementationOnce((_title, task) => task(AbortSignal.abort()));
    expect(await ask('saveBackup')).toMatchObject({ ok: true });
    expect(editor.showSaved).not.toHaveBeenCalled();
    await ask('saveBackup');
    expect(editor.pickBackupTarget).toHaveBeenLastCalledWith(expect.stringMatching(/^project-\d{4}-\d\d-\d\d\.bundle$/), test.repo.root);
    expect(editor.showSaved).toHaveBeenLastCalledWith(file, undefined);
    await test.write('README.md', 'changed\n');
    await controller.saveBackup();
    expect(editor.showSaved).toHaveBeenLastCalledWith(file, 'It doesn’t have changes you haven’t committed.');

    // On a new computer, there’s no project yet.
    const empty = start([]);
    await empty.controller.discover();
    empty.editor.pickBackup.mockResolvedValue({ file, parent });
    expect(await empty.ask('openBackup')).toMatchObject({ ok: true });
    expect(empty.editor.openFolder).toHaveBeenCalledExactlyOnceWith(join(parent, 'mine'));
    expect(await empty.ask('saveBackup')).toMatchObject({ ok: false });
    empty.editor.pickBackup.mockResolvedValue({ file: join(parent, 'mine', 'README.md'), parent });
    expect(await empty.ask('openBackup')).toMatchObject({ ok: false, error: { message: '“README.md” isn’t a backup from Git.' } });
  });

  it('saves a version as a zip file, and plans to remove a file from the history', async () => {
    const test = await TestRepo.create();
    const { controller, ask, editor, messages } = start([test.root]);
    await controller.discover();
    await ask('getState');
    const commit = await test.git('rev-parse', 'HEAD');
    await test.commitFile('a.txt', 'a\n');
    // Closing the dialog is fine.
    expect(await ask('saveArchive', { commit })).toMatchObject({ ok: true });
    expect(editor.showSaved).not.toHaveBeenCalled();
    const target = join(await temporaryFolder(), 'x.zip');
    editor.pickArchive.mockResolvedValue(target);
    await ask('saveArchive', { commit });
    expect(editor.pickArchive).toHaveBeenLastCalledWith(`project-${commit.slice(0, 7)}.zip`, test.repo.root);
    expect(editor.showSaved).toHaveBeenCalledExactlyOnceWith(target);
    expect((await readFile(target)).subarray(0, 2).toString()).toBe('PK');
    await controller.saveArchive();
    expect(editor.showSaved).toHaveBeenCalledTimes(2);
    editor.withProgress.mockImplementationOnce((_title, task) => task(AbortSignal.abort()));
    expect(await ask('saveArchive', { commit })).toMatchObject({ ok: true });
    expect(await ask('saveArchive', { commit: '1'.repeat(40) })).toMatchObject({ ok: false });
    expect(editor.showSaved).toHaveBeenCalledTimes(2);

    expect(await ask('getPeople')).toMatchObject({ ok: true, result: [] });
    await controller.startRemoving(join(test.root, 'config', 'a.env'));
    expect(messages.flatMap((message) => (message.kind === 'openOperation' ? [message.operation] : [])).at(-1)).toEqual({ type: 'removeFromHistory', path: 'config/a.env', ignore: true });
    await controller.startRenaming(join(test.root, 'config', 'a.env'));
    const lastOpened = () => messages.flatMap((message) => (message.kind === 'openOperation' ? [message.operation] : [])).at(-1);
    expect(lastOpened()).toEqual({ type: 'renameFile', path: 'config/a.env', to: 'config/a.env' });
    await controller.startMarking(join(test.root, 'README.md'));
    expect(lastOpened()).toEqual({ type: 'setRunnable', path: 'README.md', runnable: true });
    await test.git('update-index', '--chmod=+x', 'README.md');
    await controller.startMarking(join(test.root, 'README.md'));
    expect(lastOpened()).toEqual({ type: 'setRunnable', path: 'README.md', runnable: false });
    const empty = start([(await TestRepo.create({ commit: false })).root]);
    await empty.controller.discover();
    await expect(empty.controller.saveArchive()).rejects.toThrow('nothing to save yet');
  });

  it('compares with what’s on the remote, without a branch, and not before the first commit', async () => {
    const { local } = await TestRepo.withRemote();
    const { controller, editor } = start([local.root]);
    await controller.discover();
    const { root } = local.repo;
    await controller.showCompare();
    expect(editor.openCompare).toHaveBeenLastCalledWith({ root, left: 'refs/heads/main', right: 'refs/remotes/origin/main' });
    await local.git('checkout', '--quiet', '--detach');
    const oid = await local.git('rev-parse', 'HEAD');
    await controller.showCompare();
    expect(editor.openCompare).toHaveBeenLastCalledWith({ root, left: oid, right: oid });
    const empty = start([(await TestRepo.create({ commit: false })).root]);
    await empty.controller.discover();
    await expect(empty.controller.showCompare()).rejects.toThrow('Make your first commit');
    await expect(empty.controller.showSearch()).rejects.toThrow('Make your first commit');
  });

  it('serves the setup page, and only opens what’s listed there', async () => {
    const { test } = await repoWithSubmodule();
    await test.performOk({ type: 'addHook', name: 'pre-commit', command: 'npm test' });
    const { controller, ask, editor } = start([test.root]);
    await controller.discover();
    expect(await ask('getSetup')).toMatchObject({
      result: {
        submodules: { ok: true, value: [{ path: 'libs/library', status: 'recorded' }] },
        folders: { ok: true, value: { active: false } },
        largeFiles: { ok: true, value: { patterns: [] } },
        hooks: { ok: true, value: { items: [{ name: 'pre-commit', enabled: true }] } },
        signing: { ok: true, value: { enabled: false } },
      },
    });
    await ask('openSetup');
    expect(editor.openSetup).toHaveBeenCalledOnce();
    await ask('openHook', { name: 'pre-commit' });
    expect(editor.openFile).toHaveBeenCalledWith(join(test.root, '.git/hooks/pre-commit'));
    expect(await ask('openHook', { name: 'pre-push' })).toMatchObject({ ok: false });
    await ask('openSubmodule', { path: 'libs/library' });
    expect(editor.openFolder).toHaveBeenCalledWith(join(test.root, 'libs/library'));
    expect(await ask('openSubmodule', { path: 'libs' })).toMatchObject({ ok: false });
    await test.git('submodule', '--quiet', 'deinit', '--', 'libs/library');
    expect(await ask('openSubmodule', { path: 'libs/library' })).toMatchObject({ ok: false });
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

it('tests a connection, and says nothing when that’s cancelled', async () => {
  const { local } = await TestRepo.withRemote();
  const { controller, ask, editor } = start([local.root]);
  await controller.discover();
  expect(await ask('testConnection', { remote: 'origin' })).toMatchObject({ ok: true, result: { reads: true, pushes: true, problem: null } });
  expect(editor.withProgress).toHaveBeenLastCalledWith('Testing the connection…', expect.anything());
  editor.withProgress.mockImplementationOnce((_title, task) => task(AbortSignal.abort()));
  expect(await ask('testConnection', { remote: 'origin' })).toMatchObject({ ok: true, result: null });
  expect(await ask('testConnection', { remote: 'nowhere' })).toMatchObject({ ok: false });
});

it('checks and repairs a project that can’t even be opened', async () => {
  const test = await TestRepo.create();
  const { controller, ask, editor } = start([test.root]);
  await controller.discover();
  await writeFile(join(test.root, '.git/index'), 'garbage');
  await controller.refresh();
  expect(await ask('getState', {})).toMatchObject({ ok: true, result: { status: 'error', canCheck: true } });
  expect(await ask('checkProject', {})).toMatchObject({ ok: true, result: { problems: ['The list of staged files, which can’t be read'], fixed: [] } });
  editor.withProgress.mockImplementationOnce((_title, task) => task(AbortSignal.abort()));
  expect(await ask('checkProject', {})).toMatchObject({ ok: true, result: null });
  editor.withProgress.mockImplementationOnce((_title, task) => task(AbortSignal.abort()));
  expect(await ask('repairProject', { download: false })).toMatchObject({ ok: true, result: null });
  expect(await ask('repairProject', { download: false })).toMatchObject({ ok: true, result: { problems: [], fixed: [expect.any(String)] } });
  expect(await ask('getState', {})).toMatchObject({ ok: true, result: { status: 'ready' } });
});
