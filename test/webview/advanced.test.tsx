import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { ConflictKind, FileChange, RebaseItem, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { explainConflict } from '../../webview/src/components/Conflicts';
import { ancestors, lineBetween } from '../../webview/src/lib/history';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

type Handlers = ConstructorParameters<typeof FakeHost>[0];

async function sidebar(state: Partial<RepoState> = {}, handlers: Handlers = {}, mode: 'beginner' | 'expert' = 'beginner') {
  const host = new FakeHost({ ...agreeable, getState: () => ready(state, mode), ...handlers });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('region', { name: 'Branches' });
  return { host, user };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const region = (name: string) => within(screen.getByRole('region', { name }));
const noViolations = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  expect(violations.map((violation) => violation.id)).toEqual([]);
};
const edited = [{ path: 'a.txt', kind: 'modified' as const }];
const stashes = [
  { oid: OID('1'), name: 'Half done', branch: 'main', date: 1_700_000_000 },
  { oid: OID('2'), name: null, branch: 'login', date: 1_700_000_000 },
];

describe('stashes', () => {
  it('stay out of the way until there’s something to stash', async () => {
    const { host } = await sidebar();
    expect(screen.queryByRole('region', { name: 'Stashes' })).not.toBeInTheDocument();
    host.update(ready({ unstaged: edited }));
    expect(button('Stash changes')).toBeEnabled();
    host.update(ready({ stashes }));
    expect(button('Stash changes')).toBeDisabled();
  });

  it('take a name and can leave new files out', async () => {
    const { host, user } = await sidebar({ unstaged: edited });
    await user.click(button('Stash changes'));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Name (optional)' }), 'Later');
    await user.click(dialog.getByRole('checkbox', { name: 'Include new files' }));
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'stash', message: 'Later', untracked: false }]);
  });

  it('come back or go away, by ID', async () => {
    const { host, user } = await sidebar({ stashes });
    await user.click(region('Stashes').getByRole('button', { name: /^Half done/ }));
    const dialog = within(await screen.findByRole('dialog'));
    const confirm = await dialog.findByRole('button', { name: 'Do it now' });
    await user.click(dialog.getByRole('checkbox', { name: 'Keep the stash too' }));
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(button('Delete stash Changes from login'));
    await waitFor(() =>
      expect(host.executed()).toEqual([
        { type: 'applyStash', stash: OID('1'), keep: true },
        { type: 'dropStash', stash: OID('2') },
      ]),
    );
  });
});

describe('conflicts', () => {
  const file = (path: string, conflict?: ConflictKind): FileChange => ({ path, kind: 'conflicted', ...(conflict ? { conflict } : {}) });
  const sides = { ours: 'main', theirs: 'login' };

  it('name both sides and explain each file', async () => {
    const conflicted = [file('dir/both.txt', 'both-changed'), file('gone.txt', 'deleted-here')];
    const { host, user } = await sidebar({ inProgress: 'merge', conflicted, sides });
    expect(screen.getByText('Both sides changed the same lines.')).toBeInTheDocument();
    expect(screen.getByText('Deleted in main, changed in login.')).toBeInTheDocument();
    await user.click(button('Use login: both.txt'));
    await user.click(button('Delete the file: gone.txt'));
    await waitFor(() =>
      expect(host.executed()).toEqual([
        { type: 'resolve', paths: ['dir/both.txt'], side: 'theirs' },
        { type: 'resolve', paths: ['gone.txt'], side: 'ours' },
      ]),
    );
    await noViolations();
  });

  it('offer one choice when both sides deleted the file', async () => {
    await sidebar({ inProgress: 'merge', conflicted: [file('gone.txt', 'both-deleted')], sides });
    expect(region('Conflicts').getAllByRole('button', { name: /Delete the file/ })).toHaveLength(1);
  });

  it('still work without an action in progress, as after a stash', async () => {
    await sidebar({ conflicted: [file('a.txt')], sides: null });
    expect(button('Use your version: a.txt')).toBeInTheDocument();
    expect(screen.queryByText(/No changes/)).not.toBeInTheDocument();
  });

  it.each([
    ['both-added', /added this file, with different/],
    ['both-deleted', /deleted or renamed/],
    ['added-here', /Only main has/],
    ['added-there', /Only login has/],
    ['deleted-there', /Changed in main, deleted in login/],
  ] as const)('explain %s', (kind, text) => {
    expect(explainConflict(kind, 'main', 'login')).toMatch(text);
  });

  it('show how far a rebase is, and let you skip', async () => {
    const step = { current: 1, total: 3 };
    const { host, user } = await sidebar({ inProgress: 'rebase', sides: { ours: 'x', theirs: '“Add login”', step } });
    expect(screen.getByText(/commit 1 of 3, “Add login”/)).toBeInTheDocument();
    await user.click(button('Continue rebase'));
    await user.click(button('Skip this commit'));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'continue' }, { type: 'skip' }]));
    host.update(ready({ inProgress: 'rebase', sides: { ours: 'x', theirs: 'y', step: { current: 3, total: 3 } } }));
    expect(button('Finish rebase')).toBeInTheDocument();
  });

  it('hide the commit box when it can’t be used, and keep the draft', async () => {
    const { host, user } = await sidebar({ staged: edited });
    await user.type(screen.getByRole('textbox', { name: 'Commit message' }), 'My draft');
    host.update(ready({ inProgress: 'rebase', staged: edited }));
    expect(screen.queryByRole('textbox', { name: 'Commit message' })).not.toBeInTheDocument();
    host.update(ready({ staged: edited }));
    expect(screen.getByRole('textbox', { name: 'Commit message' })).toHaveValue('My draft');
  });

  it('can’t be skipped in a merge', async () => {
    await sidebar({ inProgress: 'merge' });
    expect(screen.queryByRole('button', { name: 'Skip this commit' })).not.toBeInTheDocument();
  });
});

describe('recovering lost work', () => {
  const entries = [
    { id: '2', label: 'Discard changes in 2 files', time: Date.now(), undone: false, branch: 'main', commit: OID('b') },
    { id: '1', label: 'Create branch x', time: Date.now(), undone: true, branch: 'main', commit: OID('a') },
  ];
  const files: FileChange[] = [
    { path: 'dir/a.txt', kind: 'modified' },
    { path: 'b.txt', kind: 'deleted' },
  ];
  const handlers: Handlers = {
    getRecovery: () => ({ entries, lost: [commit({ oid: OID('c'), subject: 'Lost idea' })] }),
    getRecoveryFiles: ({ entry }) => (entry === '2' ? files : []),
  };

  it('asks for nothing until it’s opened, and again when the repository changes', async () => {
    const { host, user } = await sidebar({}, handlers);
    expect(host.sent('getRecovery')).toHaveLength(0);
    await user.click(screen.getByText('Recover lost work'));
    await screen.findByText('Discard changes in 2 files');
    expect(screen.getByText(/just now, undone/)).toBeInTheDocument();
    host.update(ready({ unstaged: edited }));
    await waitFor(() => expect(host.sent('getRecovery')).toHaveLength(2));
  });

  it('brings back one file or all of them', async () => {
    const { host, user } = await sidebar({}, handlers);
    await user.click(screen.getByText('Recover lost work'));
    await user.click(await screen.findByText('Discard changes in 2 files'));
    await user.click(await screen.findByRole('button', { name: 'Bring back a.txt' }));
    await user.click(button('Bring back all 2 files'));
    await waitFor(() =>
      expect(host.executed()).toEqual([
        { type: 'restoreFiles', entry: '2', paths: ['dir/a.txt'] },
        { type: 'restoreFiles', entry: '2', paths: ['dir/a.txt', 'b.txt'] },
      ]),
    );
    await noViolations();
  });

  it('makes branches from lost commits and earlier points', async () => {
    const { user } = await sidebar({}, handlers);
    await user.click(screen.getByText('Recover lost work'));
    await user.click(await screen.findByText('Lost idea'));
    expect(await screen.findByText('Starts from ccccccc')).toBeInTheDocument();
    await user.click(button('Cancel'));
    await user.click(screen.getByText('Discard changes in 2 files'));
    await user.click(await screen.findByRole('button', { name: 'New branch from before this' }));
    expect(await screen.findByText('Starts from bbbbbbb')).toBeInTheDocument();
    await user.click(button('Cancel'));
    // Nothing moved in the other one, so a branch from there would be the same as one from here.
    await user.click(screen.getByText('Create branch x'));
    await screen.findByText('This action didn’t replace or delete any files.');
    expect(screen.getAllByRole('button', { name: 'New branch from before this' })).toHaveLength(1);
  });

  it('explains itself when it’s empty, and shows errors', async () => {
    const { host, user } = await sidebar({}, { getRecovery: () => ({ entries: [], lost: [] }) });
    await user.click(screen.getByText('Recover lost work'));
    expect(await screen.findByText(/Nothing here yet/)).toBeInTheDocument();
    expect(host.sent('getRecovery')).toHaveLength(1);
  });

  it('shows why it can’t be read', async () => {
    const { user } = await sidebar({}, {
      getRecovery: () => {
        throw new Error('No access.');
      },
    });
    await user.click(screen.getByText('Recover lost work'));
    expect(await screen.findByText('No access.')).toBeInTheDocument();
  });
});

describe('the graph', () => {
  // c and b are on main, on top of a. d is on another branch.
  const commits = [
    commit({ oid: OID('d'), parents: [OID('a')], subject: 'Elsewhere' }),
    commit({ oid: OID('c'), parents: [OID('b')], subject: 'Newest' }),
    commit({ oid: OID('b'), parents: [OID('a')], subject: 'Middle' }),
    commit({ oid: OID('a'), parents: [], subject: 'Oldest' }),
  ];
  const head = { branch: 'main', oid: OID('c'), upstream: null, ahead: 0, behind: 0, upstreamGone: false };

  async function graph(handlers: Handlers = {}) {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ head, refs: [] }),
      getLog: () => ({ commits, hasMore: false }),
      getCommit: ({ oid }) => ({ ...commits.find((c) => c.oid === oid)!, body: 'Because.', files: [], published: false }),
      plan: () => ({ ok: true, plan: plan({ todo: ['pick 1234567 Middle'] }), needsConfirm: false }),
      ...handlers,
    });
    const user = show(<App view="graph" />, host);
    await screen.findByText('Newest');
    return { host, user };
  }
  async function editor(handlers: Handlers = {}) {
    const result = await graph(handlers);
    await result.user.click(screen.getByText('Oldest'));
    await result.user.click(await screen.findByRole('button', { name: 'Edit from here (3 commits)' }));
    const dialog = within(await screen.findByRole('dialog'));
    const order = () => dialog.getAllByRole('combobox').map((select) => select.getAttribute('aria-label')!.replace('What to do with ', ''));
    const submit = async () => {
      await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
      await result.user.click(dialog.getByRole('button', { name: 'Do it now' }));
      await waitFor(() => expect(result.host.executed()).toHaveLength(1));
      const [operation] = result.host.executed();
      if (operation?.type !== 'rebase') throw new Error('Expected a rebase.');
      return operation;
    };
    return { ...result, dialog, order, submit };
  }

  it('offers copying for commits elsewhere, and reverting for commits here', async () => {
    const { host, user } = await graph();
    await user.click(screen.getByText('Elsewhere'));
    await user.click(await screen.findByRole('button', { name: 'Copy to main' }));
    expect(host.executed()).toEqual([{ type: 'cherryPick', commit: OID('d') }]);
    expect(screen.queryByRole('button', { name: /Revert|Edit/ })).not.toBeInTheDocument();
    await user.click(screen.getByText('Middle'));
    expect(await screen.findByRole('button', { name: 'Revert commit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy to main' })).not.toBeInTheDocument();
  });

  it('lists commits newest first, and sends them oldest first', async () => {
    const { user, dialog, order, submit } = await editor();
    expect(order()).toEqual(['Newest', 'Middle', 'Oldest']);
    expect(dialog.getByText('pick 1234567 Middle')).toBeInTheDocument();
    await noViolations();
    await user.selectOptions(dialog.getByRole('combobox', { name: 'What to do with Middle' }), 'Remove');
    expect(await submit()).toEqual({
      type: 'rebase',
      base: null,
      items: [
        { commit: OID('a'), action: 'pick' },
        { commit: OID('b'), action: 'drop' },
        { commit: OID('c'), action: 'pick' },
      ] satisfies RebaseItem[],
    });
  });

  it('moves commits with the keyboard, keeps the focus, and says where they went', async () => {
    const { user, dialog, order } = await editor();
    expect(dialog.getByRole('button', { name: 'Move Newest up' })).toBeDisabled();
    dialog.getByRole('button', { name: 'Move Oldest up' }).focus();
    await user.keyboard('{Enter}');
    expect(order()).toEqual(['Newest', 'Oldest', 'Middle']);
    expect(dialog.getByRole('button', { name: 'Move Oldest up' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(order()).toEqual(['Oldest', 'Newest', 'Middle']);
    // Its button is off at the top, so the focus goes to the other one.
    expect(dialog.getByRole('button', { name: 'Move Oldest down' })).toHaveFocus();
    expect(dialog.getByText('Oldest is now 1 of 3.')).toBeInTheDocument();
  });

  it('starts a new message from the whole old one', async () => {
    const { user, dialog, submit } = await editor();
    await user.selectOptions(dialog.getByRole('combobox', { name: 'What to do with Newest' }), 'Change message');
    const message = dialog.getByRole('textbox', { name: 'New message for Newest' });
    await waitFor(() => expect(message).toHaveValue('Newest\n\nBecause.'));
    await user.type(message, ' More.');
    expect((await submit()).items[2]).toEqual({ commit: OID('c'), action: 'reword', message: 'Newest\n\nBecause. More.' });
  });

  it('says what to do first without calling it an error', async () => {
    const { dialog } = await editor({ plan: () => ({ ok: false, problem: 'Nothing to change yet.' }) });
    const text = await dialog.findByText('Nothing to change yet.');
    expect(text.closest('.message')).toHaveClass('message-info');
    expect(dialog.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
});

describe('finding commits to edit', () => {
  const commits = [
    commit({ oid: 'e', parents: ['d'] }),
    commit({ oid: 'd', parents: ['c', 'x'] }),
    commit({ oid: 'x', parents: ['b'] }),
    commit({ oid: 'c', parents: ['b'] }),
    commit({ oid: 'b', parents: ['a'] }),
    commit({ oid: 'z', parents: ['a'] }),
  ];

  it('follows every parent for the history', () => {
    expect([...ancestors(commits, 'd')].sort()).toEqual(['a', 'b', 'c', 'd', 'x']);
    expect(ancestors(commits, null).size).toBe(0);
  });

  it('stops at merges, other branches and the end of what’s loaded', () => {
    expect(lineBetween(commits, 'c', 'b')?.map(({ oid }) => oid)).toEqual(['c', 'b']);
    expect(lineBetween(commits, 'e', 'e')).toHaveLength(1);
    expect(lineBetween(commits, 'e', 'c')).toBeNull();
    expect(lineBetween(commits, 'c', 'z')).toBeNull();
    expect(lineBetween(commits, null, 'c')).toBeNull();
  });
});
