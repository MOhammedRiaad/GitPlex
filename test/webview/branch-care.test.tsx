import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, CommitSummary, Comparison, FinishedBranches, Identity, OperationRequest, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, remote } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const isEmpty = (operation: OperationRequest) =>
  (operation.type === 'deleteBranches' && operation.branches.length === 0) || (operation.type === 'copyCommits' && operation.commits.length === 0);
/** Refuses until something is chosen, as the planner does. */
const careful: ConstructorParameters<typeof FakeHost>[0] = {
  ...agreeable,
  plan: ({ operation }) =>
    isEmpty(operation) ? { ok: false, problem: 'Choose something.' } : { ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true },
};
const noProblems = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations).toEqual([]);
};

const finished: FinishedBranches = {
  main: 'main',
  branches: [
    { name: 'fresh', reason: 'same', date: 1_700_000_000, subject: 'x' },
    { name: 'squashed', reason: 'gone', date: 1_700_000_000, subject: 'x' },
    { name: 'newer', reason: 'merged', date: 1_700_000_000, subject: 'x' },
    { name: 'older', reason: 'merged', date: 1_600_000_000, subject: 'x' },
  ],
  others: 2,
};

describe('cleaning up branches', () => {
  async function open(result: FinishedBranches | Error = finished) {
    const host = new FakeHost({
      ...careful,
      getState: () => ready(),
      getFinishedBranches: () => {
        if (result instanceof Error) throw result;
        return result;
      },
    });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Clean up' }));
    return { host, user, dialog: within(await screen.findByRole('dialog', { name: 'Clean up branches' })) };
  }

  it('starts with the merged ones, and explains the others', async () => {
    const { host, user, dialog } = await open();
    const boxes = await dialog.findAllByRole('checkbox');
    expect(boxes.map((box) => box.closest('label')!.textContent)).toEqual([
      expect.stringMatching(/^older merged into main, last commit/),
      expect.stringMatching(/^newer merged into main, last commit/),
      expect.stringMatching(/^squashed deleted on the remote, but not all of it is in main/),
      expect.stringMatching(/^fresh same as main, so it may be new/),
    ]);
    await waitFor(() => expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([true, true, false, false]));
    expect(dialog.getByText(/2 other branches aren’t listed, because they have commits/)).toBeVisible();
    await noProblems();
    await user.click(boxes[2]!);
    await user.click(boxes[1]!);
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'deleteBranches', branches: ['older', 'squashed'] }]));
  });

  it('doesn’t delete anything when Enter is pressed in the list', async () => {
    const { host, user, dialog } = await open();
    await dialog.findByRole('button', { name: 'Go' });
    dialog.getAllByRole('checkbox')[0]!.focus();
    await user.keyboard('{Enter}');
    expect(host.executed()).toEqual([]);
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('chooses all or none, without a complaint about none', async () => {
    const { user, dialog } = await open();
    await user.click(await dialog.findByRole('button', { name: 'Choose all' }));
    for (const box of dialog.getAllByRole('checkbox')) expect(box).toBeChecked();
    await user.click(dialog.getByRole('button', { name: 'Choose none' }));
    for (const box of dialog.getAllByRole('checkbox')) expect(box).not.toBeChecked();
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Continue' })).toBeDisabled());
    expect(dialog.queryByText(/Choose something/)).not.toBeInTheDocument();
  });

  it('says when nothing looks finished, or when it can’t tell', async () => {
    const { dialog } = await open({ main: null, branches: [], others: 1 });
    expect(await dialog.findByText('No branch looks finished.')).toBeVisible();
    expect(dialog.getByText(/1 other branch isn’t listed, because it has commits that aren’t in the main branch yet/)).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });

  it('shows what went wrong', async () => {
    const { dialog } = await open(new Error('Git is gone.'));
    expect(await dialog.findByText('Git is gone.')).toBeVisible();
  });

  it('isn’t offered with a single branch', async () => {
    show(<App view="sidebar" />, new FakeHost({ getState: () => ready({ refs: [local('main'), remote('origin/a')] }) }));
    await screen.findByRole('heading', { name: 'Branches' });
    expect(screen.queryByRole('button', { name: 'Clean up' })).not.toBeInTheDocument();
  });
});

describe('a branch and its remote', () => {
  const refs = [
    local('main', { upstream: 'origin/main', behind: 1 }),
    local('ready', { upstream: 'origin/ready', behind: 2 }),
    local('split', { upstream: 'origin/split', behind: 2, ahead: 1 }),
    local('gone', { upstream: 'origin/gone', upstreamGone: true }),
    local('topic/x'),
    remote('origin/main'),
    remote('origin/x'),
    remote('origin/topic/x'),
  ];
  const worktrees: RepoState['worktrees'] = [];

  it('can be updated only when that just moves it forward', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ refs, worktrees }) });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Update ready without switching to it' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'updateBranch', branch: 'ready' }]));
    expect(screen.getAllByRole('button', { name: /^Update/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Choose the remote branch/ })).not.toBeInTheDocument();
  });

  it('can be linked in expert mode, starting with the same name', async () => {
    const host = new FakeHost({ ...careful, getState: () => ready({ refs, worktrees }, 'expert') });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Choose the remote branch for topic/x' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Do it' }));
    const list = dialog.getByLabelText('Remote branch for topic/x');
    expect(list).toHaveValue('origin/topic/x');
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['None', 'origin/main', 'origin/x', 'origin/topic/x']);
    await user.selectOptions(list, 'None');
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'setUpstream', branch: 'topic/x', upstream: null }]));
    await user.click(button('Choose the remote branch for gone'));
    expect(await screen.findByLabelText('Remote branch for gone')).toHaveValue('');
  });

  it('doesn’t complain about the current link before anything changes', async () => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ refs, worktrees }, 'expert'),
      plan: () => ({ ok: false, problem: 'Linked already.' }),
    });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Choose the remote branch for ready' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Link to a remote branch' }));
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    expect(dialog.queryByText('Linked already.')).not.toBeInTheDocument();
    await user.selectOptions(dialog.getByLabelText('Remote branch for ready'), 'origin/x');
    expect(await dialog.findByText('Linked already.')).toBeVisible();
  });
});

describe('copying commits from a comparison', () => {
  const items = [
    commit({ oid: OID('3'), subject: 'Third' }),
    commit({ oid: OID('2'), subject: 'A merge', parents: [OID('1'), OID('9')] }),
    commit({ oid: OID('1'), subject: '' }),
  ];
  const comparison = (onlyRight: Comparison['onlyRight']): Comparison => ({
    left: commit(),
    right: commit({ oid: OID('3') }),
    from: OID('a'),
    onlyLeft: { items: [], total: 0 },
    onlyRight,
    files: [],
    related: true,
  });
  async function open(onlyRight: Comparison['onlyRight'], left = 'refs/heads/main') {
    const host = new FakeHost({ ...careful, getState: () => ready(), getComparison: () => comparison(onlyRight) });
    const user = show(<App view="compare" target={{ root: '/project', left, right: 'refs/heads/feature' }} />, host);
    await screen.findByText(/^feature has/);
    return { host, user };
  }

  it('lists the ones that can be copied together', async () => {
    const { host, user } = await open({ items, total: 53 });
    await user.click(button('Copy commits to main'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Copy commits' }));
    const boxes = dialog.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).not.toBeChecked();
    expect(dialog.getByText(/^1 merge left out/)).toBeVisible();
    expect(dialog.getByText(/50 older ones not shown/)).toBeVisible();
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    expect(dialog.queryByText('Choose something.')).not.toBeInTheDocument();
    await noProblems();
    await user.click(dialog.getByRole('checkbox', { name: /no message/ }));
    await user.click(boxes[0]!);
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'copyCommits', commits: [OID('3'), OID('1')] }]));
  });

  it('is only offered to the branch you’re on, and not for merges alone', async () => {
    await open({ items, total: 3 }, 'refs/tags/v1');
    expect(screen.queryByRole('button', { name: /^Copy commits/ })).not.toBeInTheDocument();
  });

  it('isn’t offered for merges alone', async () => {
    await open({ items: [items[1]!], total: 1 });
    expect(screen.queryByRole('button', { name: /^Copy commits/ })).not.toBeInTheDocument();
  });
});

describe('changing the author', () => {
  const wrong = { author: 'Work Me', email: 'me@work.example' };
  const commits: CommitSummary[] = [
    commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newest', ...wrong }),
    commit({ oid: OID('b'), parents: [OID('c')], subject: 'Somebody else’s' }),
    commit({ oid: OID('c'), parents: [], subject: 'Oldest', ...wrong }),
  ];
  async function open(identity: Identity | Error, subject = /Oldest/) {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready(),
      getLog: () => ({ commits, hasMore: false }),
      getCommit: ({ oid }): CommitDetails => ({
        ...commits.find((item) => item.oid === oid)!,
        body: '',
        files: [],
        published: false,
        inHead: true,
        signature: null,
      }),
      getIdentity: () => {
        if (identity instanceof Error) throw identity;
        return identity;
      },
      plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Change author' }), needsConfirm: true }),
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: subject }));
    await user.click(await screen.findByText('More actions'));
    await user.click(screen.getByRole('button', { name: 'Change the author' }));
    return { host, user, dialog: within(await screen.findByRole('dialog')) };
  }

  it('fills in your own name, and can include newer commits', async () => {
    const { host, user, dialog } = await open({ name: 'Me', email: 'me@home.example', own: false });
    await waitFor(() => expect(dialog.getByLabelText('Name')).toHaveValue('Me'));
    expect(dialog.getByText('Now from Work Me <me@work.example>')).toBeVisible();
    await user.clear(dialog.getByLabelText('Email'));
    await user.type(dialog.getByLabelText('Email'), 'x@y');
    await user.click(dialog.getByRole('checkbox', { name: 'Also change 1 newer commit from the same person' }));
    await noProblems();
    await user.click(await dialog.findByRole('button', { name: 'Change author' }));
    await waitFor(() =>
      expect(host.executed()).toEqual([{ type: 'changeAuthor', commit: OID('c'), name: 'Me', email: 'x@y', newer: true }]),
    );
  });

  it.each<[string, Identity | Error]>([
    ['Git doesn’t know you', { name: null, email: null, own: false }],
    ['the settings can’t be read', new Error('No.')],
  ])('starts with the current author when %s', async (_, identity) => {
    const { dialog } = await open(identity, /Newest/);
    await waitFor(() => expect(dialog.getByLabelText('Name')).toHaveValue('Work Me'));
    expect(dialog.getByLabelText('Email')).toHaveValue('me@work.example');
    // Nothing is newer.
    expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('lets people empty a field', async () => {
    const { user, dialog } = await open({ name: 'Me', email: 'me@home.example', own: false });
    await waitFor(() => expect(dialog.getByLabelText('Name')).toHaveValue('Me'));
    await user.clear(dialog.getByLabelText('Name'));
    await user.clear(dialog.getByLabelText('Email'));
    expect(dialog.getByLabelText('Name')).toHaveValue('');
  });
});
