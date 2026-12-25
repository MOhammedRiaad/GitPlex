import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { App } from '../../webview/src/App';
import type { ViewState } from '../../src/shared/protocol';
import { local, remote, repoState } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const file = (path: string, kind = 'modified' as const) => ({ path, kind });
const button = (name: string | RegExp) => screen.getByRole('button', { name });

async function open(state: ViewState, handlers: ConstructorParameters<typeof FakeHost>[0] = agreeable) {
  const host = new FakeHost({ getState: () => state, ...handlers });
  const user = show(<App view="sidebar" />, host);
  await waitFor(() => expect(screen.queryByText('Looking for a repository…')).not.toBeInTheDocument());
  return { host, user };
}

describe('without a repository', () => {
  it('offers to start tracking the open folder', async () => {
    const { host, user } = await open({ status: 'none', hasFolder: true });
    await user.click(button('Start tracking this folder'));
    expect(host.sent('initRepository')).toHaveLength(1);
  });

  it('offers only to clone when no folder is open', async () => {
    const { host, user } = await open({ status: 'none', hasFolder: false });
    expect(screen.queryByRole('button', { name: /tracking/ })).not.toBeInTheDocument();
    await user.click(button('Clone a repository'));
    expect(host.sent('cloneRepository')).toHaveLength(1);
  });

  it('explains errors and links to the log', async () => {
    const { host, user } = await open({ status: 'error', message: 'Git wasn’t found.', suggestion: 'Install Git.' });
    expect(screen.getByText('Install Git.')).toBeInTheDocument();
    await user.click(button('Show log'));
    expect(host.sent('showLog')).toHaveLength(1);
  });
});

describe('syncing', () => {
  it('shows how many commits wait on each side', async () => {
    const { host, user } = await open(ready({ head: { ...repoState().head, ahead: 2, behind: 1 } }));
    await user.click(button('Push 2'));
    expect(host.sent('plan')[0]!.operation).toEqual({ type: 'push', force: false });
    expect(button('Pull 1')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Force push' })).not.toBeInTheDocument();
  });

  it('offers a force push only to experts, and only when needed', async () => {
    const { host, user } = await open(ready({ head: { ...repoState().head, ahead: 1, behind: 1 } }, 'expert'));
    await user.click(button('Force push'));
    expect(host.sent('plan')[0]!.operation).toEqual({ type: 'push', force: true });
  });

  it('leads everyone to a force push after they changed the history, and not to a pull', async () => {
    const { host, user } = await open(ready({ head: { ...repoState().head, ahead: 1, behind: 2, replaced: 2 } }));
    expect(button('Force push')).toHaveClass('waiting');
    expect(button('Pull 2')).not.toHaveClass('waiting');
    expect(button('Push 1')).not.toHaveClass('waiting');
    await user.click(button('Force push'));
    expect(host.sent('plan')[0]!.operation).toEqual({ type: 'push', force: true });
  });

  it('publishes a branch that isn’t on the remote', async () => {
    await open(ready({ head: { ...repoState().head, upstream: null } }));
    expect(button('Publish branch')).toBeEnabled();
    expect(button('Pull')).toBeDisabled();
  });

  it('hides syncing without a remote', async () => {
    await open(ready({ remotes: [] }));
    expect(screen.queryByRole('button', { name: 'Fetch' })).not.toBeInTheDocument();
  });

  it('lets you choose another repository when there are several', async () => {
    const { host, user } = await open(ready({}, 'beginner', 2));
    await user.click(button('Change'));
    expect(host.sent('selectRepository')).toHaveLength(1);
  });
});

describe('committing', () => {
  it('needs changes and a message, and clears the message afterwards', async () => {
    const { host, user } = await open(ready({ staged: [file('a.txt')] }));
    expect(button('Commit')).toBeDisabled();
    const message = screen.getByLabelText('Commit message');
    await user.type(message, 'Fix it');
    expect(host.client.loadDraft()).toBe('Fix it');
    expect(screen.getByText(`git commit --message 'Fix it'`)).toBeInTheDocument();
    await user.click(button('Commit'));
    expect(host.executed()).toEqual([{ type: 'commit', message: 'Fix it', amend: false, all: false }]);
    expect(message).toHaveValue('');
    expect(host.client.loadDraft()).toBe('');
  });

  it('keeps the message when the commit fails', async () => {
    const { user } = await open(ready({ staged: [file('a.txt')] }), {
      ...agreeable,
      execute: () => ({ status: 'failed', message: 'A hook stopped it.', details: 'raw' }),
    });
    await user.type(screen.getByLabelText('Commit message'), 'Fix it');
    await user.click(button('Commit'));
    expect(await screen.findByText('A hook stopped it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Commit message')).toHaveValue('Fix it');
    expect(button('Show log')).toBeInTheDocument();
  });

  it('stages everything when nothing is staged, and commits with Ctrl+Enter', async () => {
    const { host, user } = await open(ready({ unstaged: [file('a.txt')] }));
    expect(button('Stage all and commit')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Commit message'), 'All{Control>}{Enter}{/Control}');
    expect(host.executed()[0]).toMatchObject({ type: 'commit', all: true });
  });

  it('restores a draft', async () => {
    const host = new FakeHost({ getState: () => ready() });
    host.client.saveDraft('Half done');
    show(<App view="sidebar" />, host);
    expect(await screen.findByLabelText('Commit message')).toHaveValue('Half done');
  });

  it('lets experts amend without a new message', async () => {
    const { host, user } = await open(ready({}, 'expert'));
    await user.click(screen.getByLabelText('Amend the last commit'));
    await user.click(button('Amend commit'));
    expect(host.executed()[0]).toEqual({ type: 'commit', message: '', amend: true, all: false });
  });

  it('is blocked by conflicts', async () => {
    const { user } = await open(ready({ staged: [file('a')], conflicted: [{ path: 'b', kind: 'conflicted' }] }));
    await user.type(screen.getByLabelText('Commit message'), 'x');
    expect(button('Commit')).toBeDisabled();
  });
});

describe('changes', () => {
  const state = ready({
    staged: [{ path: 'src/new.ts', origPath: 'src/old.ts', kind: 'renamed' }],
    unstaged: [file('a.txt'), { path: 'b.txt', kind: 'untracked' }],
  });

  it('stages, unstages and discards single files', async () => {
    const { host, user } = await open(state);
    await user.click(button('Stage a.txt'));
    await user.click(button('Unstage new.ts'));
    await user.click(button('Discard changes in b.txt'));
    expect(host.sent('plan').map(({ operation }) => operation)).toEqual([
      { type: 'stage', paths: ['a.txt'] },
      { type: 'unstage', paths: ['src/new.ts'] },
      { type: 'discard', paths: ['b.txt'] },
    ]);
  });

  it('works on whole groups', async () => {
    const { host, user } = await open(state);
    await user.click(button('Stage all'));
    await user.click(button('Discard all'));
    await user.click(button('Unstage all'));
    expect(host.sent('plan').map(({ operation }) => operation)).toEqual([
      { type: 'stage', paths: ['a.txt', 'b.txt'] },
      { type: 'discard', paths: ['a.txt', 'b.txt'] },
      { type: 'unstage', paths: ['src/new.ts'] },
    ]);
  });

  it('opens the right comparison', async () => {
    const { host, user } = await open(state);
    await user.click(button(/Renamed: ?new\.ts/));
    await user.click(button(/Modified: ?a\.txt/));
    expect(host.sent('openDiff')).toEqual([
      { path: 'src/new.ts', side: 'staged', origPath: 'src/old.ts' },
      { path: 'a.txt', side: 'unstaged' },
    ]);
  });

  it('says so when there are none', async () => {
    await open(ready());
    expect(screen.getByText(/No changes\./)).toBeInTheDocument();
  });

  it('explains staging to beginners only', async () => {
    const { host } = await open(state);
    expect(screen.getByText('These go into your next commit.')).toBeInTheDocument();
    host.update({ ...state, mode: 'expert' } as ViewState);
    expect(screen.queryByText('These go into your next commit.')).not.toBeInTheDocument();
  });
});

describe('conflicts', () => {
  it('lead to a decision, and can only be finished once resolved', async () => {
    const conflicted = [{ path: 'c.txt', kind: 'conflicted' as const }];
    const { host, user } = await open(ready({ inProgress: 'merge', conflicted }));
    expect(screen.getByText(/1 file needs your decision/)).toBeInTheDocument();
    expect(button('Finish merge')).toBeDisabled();
    await user.click(button(/Conflict: ?c\.txt/));
    expect(host.sent('openConflict')).toEqual([{ path: 'c.txt' }]);
    await user.click(button('Edit c.txt yourself'));
    expect(host.sent('openDiff')).toEqual([{ path: 'c.txt', side: 'conflicted' }]);
    await user.click(button('Mark as resolved: c.txt'));
    expect(host.executed()).toEqual([{ type: 'stage', paths: ['c.txt'] }]);
    host.update(ready({ inProgress: 'merge' }));
    await user.click(button('Finish merge'));
    await user.click(button('Abort merge'));
    expect(host.executed().slice(1)).toEqual([{ type: 'continue' }, { type: 'abort' }]);
  });
});

describe('undo and redo', () => {
  it('work from the command palette while the sidebar is still loading', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ready() });
    host.send({ kind: 'openOperation', operation: { type: 'undo' } });
    show(<App view="sidebar" />, host);
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'undo' }]));
  });

  it('name what they act on', async () => {
    const undo = { id: '1', label: 'Commit “A”', time: 0 };
    const { host, user } = await open(ready({ undo, redo: { ...undo, label: 'Merge x' } }));
    await user.click(button('Undo: Commit “A”'));
    await user.click(button('Redo: Merge x'));
    expect(host.executed()).toEqual([{ type: 'undo' }, { type: 'redo' }]);
  });

  it('are off when there’s nothing to undo', async () => {
    await open(ready());
    expect(button('Nothing to undo')).toBeDisabled();
  });
});

describe('branches', () => {
  it('lists the current one first, and switches, merges and deletes', async () => {
    const refs = [local('alpha', { ahead: 1, behind: 2, upstream: 'origin/alpha' }), local('main'), remote('origin/main')];
    const { host, user } = await open(ready({ refs }));
    const list = within(screen.getByRole('list', { name: 'Your branches' }));
    const items = list.getAllByRole('listitem');
    expect(items[0]).toHaveAttribute('aria-current', 'true');
    expect(items[1]).toHaveTextContent('1 to push, 2 to pull');
    await user.click(list.getByTitle('Switch to alpha'));
    await user.click(list.getByTitle('main is the current branch'));
    await user.click(button('Delete alpha'));
    expect(host.sent('plan').map(({ operation }) => operation)).toEqual([
      { type: 'switchBranch', branch: 'alpha' },
      { type: 'deleteBranch', branch: 'alpha', force: false },
    ]);
    expect(screen.queryByRole('button', { name: 'Delete main' })).not.toBeInTheDocument();
  });

  it('shows remote branches only when you don’t have them yet', async () => {
    const { host, user } = await open(ready({ refs: [local('main'), remote('origin/main'), remote('origin/topic')] }));
    expect(screen.queryByTitle('Work on origin/main')).not.toBeInTheDocument();
    await user.click(screen.getByTitle('Work on origin/topic'));
    expect(host.sent('plan')[0]!.operation).toEqual({ type: 'trackBranch', remoteBranch: 'origin/topic' });
  });

  it('can be filtered when there are many', async () => {
    const refs = Array.from({ length: 12 }, (_, i) => local(`topic-${i}`));
    const { user } = await open(ready({ refs }));
    await user.type(screen.getByLabelText('Filter branches'), 'topic-11');
    expect(within(screen.getByRole('list', { name: 'Your branches' })).getAllByRole('listitem')).toHaveLength(1);
    await user.type(screen.getByLabelText('Filter branches'), 'zzz');
    expect(screen.getByText(/No branch matches/)).toBeInTheDocument();
  });
});

describe('the rest', () => {
  it('switches mode and opens the graph', async () => {
    const { host, user } = await open(ready());
    expect(button('Beginner')).toHaveAttribute('aria-pressed', 'true');
    await user.click(button('Beginner'));
    await user.click(button('Expert'));
    await user.click(button('Commit graph'));
    expect(host.sent('setMode')).toEqual([{ mode: 'expert' }]);
    expect(host.sent('openGraph')).toHaveLength(1);
  });

  it('has no accessibility problems', async () => {
    await open(
      ready(
        {
          staged: [file('a')],
          unstaged: [file('b')],
          conflicted: [{ path: 'c', kind: 'conflicted' }],
          inProgress: 'merge',
          refs: [local('main'), local('x'), remote('origin/y')],
        },
        'expert',
      ),
    );
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });

  it('starts over when another repository is chosen', async () => {
    const { host, user } = await open(ready({ staged: [file('a')] }), {
      ...agreeable,
      plan: () => ({ ok: true, plan: plan(), needsConfirm: true }),
    });
    await user.click(button('Unstage a'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    host.update(ready({ root: '/other', name: 'other' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
