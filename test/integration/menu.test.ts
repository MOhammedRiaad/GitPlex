import { describe, expect, it, vi } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { Controller, type Editor } from '../../src/host/controller';
import type { HostMessage } from '../../src/shared/protocol';
import { TestRepo } from '../helpers/testRepo';

async function setUp(repositories = 1) {
  const repos: TestRepo[] = [];
  for (let i = 0; i < repositories; i++) {
    const repo = await TestRepo.create();
    await repo.commitFile('a.txt', 'a\n', 'First\n\nWith a “body”\nover two lines.');
    repos.push(repo);
  }
  const copyText = vi.fn(async (_text: string, _done?: string) => undefined);
  const editor = {
    settings: () => ({ mode: 'beginner', preview: 'auto', maxFileSize: 1e6 }),
    folders: () => repos.map((repo) => repo.root),
    pickRepository: async (found: unknown[]) => found.at(-1),
    copyText,
  } as unknown as Editor;
  const controller = new Controller(new GitRunner(), editor);
  const view = (options: { primary: boolean; graph?: boolean; root?: string }) => {
    const messages: HostMessage[] = [];
    const post = (message: HostMessage) => void messages.push(message);
    controller.connect(post, options);
    let id = 0;
    return {
      post,
      ready: () => controller.receive({ kind: 'request', id: ++id, method: 'getState', params: {} }, post),
      clicks: () => messages.filter((message) => message.kind === 'menu'),
    };
  };
  const [sidebar, graph, tab] = [view({ primary: true }), view({ primary: false, graph: true }), view({ primary: false })];
  await controller.discover();
  await Promise.all([sidebar.ready(), graph.ready(), tab.ready()]);
  const oid = await repos[0]!.git('rev-parse', 'HEAD');
  const root = controller.repository!.root;
  const commit = { webview: 'gitplex.graph', webviewSection: 'commit', gitplexCommit: oid.trim(), gitplexRoot: root };
  const branch = { webview: 'gitplex.sidebar', webviewSection: 'branch', gitplexRef: 'refs/heads/main', gitplexRoot: root };
  return { repo: repos[0]!, controller, copyText, sidebar, graph, tab, view, oid: oid.trim(), commit, branch };
}

describe('a command of a menu', () => {
  it('goes only to the view that it was chosen in', async () => {
    const { controller, sidebar, graph, tab, oid, commit, branch } = await setUp();
    await controller.runMenu('commit.revert', commit);
    expect(graph.clicks()).toEqual([{ kind: 'menu', action: 'commit.revert', target: { commit: oid } }]);
    expect(sidebar.clicks()).toEqual([]);
    await controller.runMenu('branch.merge', branch);
    expect(sidebar.clicks()).toEqual([{ kind: 'menu', action: 'branch.merge', target: { ref: 'refs/heads/main' } }]);
    expect(graph.clicks()).toHaveLength(1);
    await controller.runMenu('branch.rename', { ...branch, webview: 'gitplex.graph' });
    expect(graph.clicks()).toHaveLength(2);
    expect(sidebar.clicks()).toHaveLength(1);
    expect(tab.clicks()).toEqual([]);
  });

  it('waits for nobody when the view isn’t there', async () => {
    const { controller, sidebar, graph, view, commit } = await setUp();
    controller.dispose();
    const later = view({ primary: false, graph: true });
    await controller.runMenu('commit.revert', commit);
    // Connected, but not loaded yet.
    expect([...later.clicks(), ...graph.clicks(), ...sidebar.clicks()]).toEqual([]);
  });

  it('says where to click when it’s run with something else', async () => {
    const { controller, sidebar, graph, commit, copyText } = await setUp();
    await expect(controller.runMenu('commit.revert', undefined)).rejects.toThrow('Right-click a commit in the graph for this.');
    await expect(controller.runMenu('branch.delete', commit)).rejects.toThrow('Right-click a branch for this.');
    await expect(controller.runMenu('tag.copyName', 'v1')).rejects.toThrow('Right-click a tag in the graph for this.');
    await expect(controller.runMenu('commit.copyId', { ...commit, gitplexCommit: '--all' })).rejects.toThrow('Right-click');
    expect([...graph.clicks(), ...sidebar.clicks()]).toEqual([]);
    expect(copyText).not.toHaveBeenCalled();
  });

  it('refuses a click from before another repository was opened', async () => {
    const { controller, sidebar, graph, commit, branch, copyText } = await setUp(2);
    await controller.selectRepository();
    expect(controller.repository!.root).not.toBe(commit.gitplexRoot);
    for (const [action, argument] of [['commit.revert', commit], ['branch.delete', branch], ['branch.copyName', branch]] as const) {
      await expect(controller.runMenu(action, argument)).rejects.toThrow('Another repository was opened');
    }
    expect([...graph.clicks(), ...sidebar.clicks()]).toEqual([]);
    expect(copyText).not.toHaveBeenCalled();
  });

  it('copies an ID, the whole message and names, without asking the view', async () => {
    const { repo, controller, sidebar, graph, oid, commit, branch, copyText } = await setUp();
    await repo.git('branch', 'fix/a&(x)-🚀');
    await repo.git('tag', '--annotate', '--message', 'One', 'v1.0');
    await repo.git('update-ref', 'refs/remotes/origin/main', oid);
    await controller.runMenu('commit.copyId', commit);
    expect(copyText).toHaveBeenLastCalledWith(oid, 'Commit ID copied');
    await controller.runMenu('commit.copyMessage', commit);
    expect(copyText).toHaveBeenLastCalledWith('First\n\nWith a “body”\nover two lines.', 'Commit message copied');
    await controller.runMenu('branch.copyName', { ...branch, gitplexRef: 'refs/heads/fix/a&(x)-🚀' });
    expect(copyText).toHaveBeenLastCalledWith('fix/a&(x)-🚀', 'Branch name copied');
    await controller.runMenu('branch.copyName', { ...branch, gitplexRef: 'refs/remotes/origin/main' });
    expect(copyText).toHaveBeenLastCalledWith('origin/main', 'Branch name copied');
    await controller.runMenu('tag.copyName', { ...commit, webviewSection: 'tag', gitplexRef: 'refs/tags/v1.0' });
    expect(copyText).toHaveBeenLastCalledWith('v1.0', 'Tag name copied');
    expect([...graph.clicks(), ...sidebar.clicks()]).toEqual([]);
  });

  it('copies the IDs of several commits, one per line, from the menu and from the button', async () => {
    const { repo, controller, sidebar, graph, oid, commit, copyText } = await setUp();
    const second = await repo.commitFile('b.txt', 'b\n', 'Second');
    const several = { ...commit, webviewSection: 'commits', gitplexCommits: [second, oid] };
    await controller.runMenu('commits.copyIds', several);
    expect(copyText).toHaveBeenLastCalledWith(`${second}\n${oid}`, 'Commit IDs copied');
    await controller.receive({ kind: 'request', id: 9, method: 'copyIds', params: { commits: [oid, second] } }, graph.post);
    expect(copyText).toHaveBeenLastCalledWith(`${oid}\n${second}`, 'Commit IDs copied');
    expect([...graph.clicks(), ...sidebar.clicks()]).toEqual([]);
    copyText.mockClear();
    await expect(controller.runMenu('commits.copyIds', { ...several, gitplexCommits: [oid, '1'.repeat(40)] })).rejects.toThrow(
      'One of these commits isn’t there anymore.',
    );
    await expect(controller.runMenu('commits.revert', { ...several, gitplexCommits: [oid] })).rejects.toThrow('Select several commits');
    expect(copyText).not.toHaveBeenCalled();
    await controller.runMenu('commits.revert', several);
    expect(graph.clicks()).toEqual([{ kind: 'menu', action: 'commits.revert', target: { commits: [second, oid] } }]);
  });

  it('copies nothing for what isn’t there', async () => {
    const { controller, commit, branch, copyText } = await setUp();
    const gone = { ...commit, gitplexCommit: '1'.repeat(40) };
    await expect(controller.runMenu('commit.copyId', gone)).rejects.toThrow('That commit isn’t there anymore.');
    await expect(controller.runMenu('commit.copyMessage', gone)).rejects.toThrow('That commit isn’t there anymore.');
    await expect(controller.runMenu('branch.copyName', { ...branch, gitplexRef: 'refs/heads/gone' })).rejects.toThrow('That branch isn’t there anymore.');
    await expect(controller.runMenu('tag.copyName', { ...commit, webviewSection: 'tag', gitplexRef: 'refs/tags/gone' })).rejects.toThrow(
      'That tag isn’t there anymore.',
    );
    expect(copyText).not.toHaveBeenCalled();
  });
});
