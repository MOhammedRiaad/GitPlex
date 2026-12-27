import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitSummary, Mode, Ref } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { currentRefs, filterLabel, listNames } from '../../webview/src/components/GraphFilter';
import { commit, local, OID, remote, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const commits: CommitSummary[] = [
  commit({ oid: OID('a'), parents: [OID('b'), OID('c')], subject: 'Merge side' }),
  commit({ oid: OID('c'), parents: [OID('d')], subject: 'Theirs' }),
  commit({ oid: OID('b'), parents: [OID('d')], subject: 'Ours' }),
  commit({ oid: OID('d'), parents: [], subject: 'Start' }),
];
const refs: Ref[] = [local('main'), local('side', { oid: OID('c') }), remote('origin/main'), tag('v1')];

async function open(options: { mode?: Mode; refs?: Ref[]; state?: object; handlers?: object } = {}) {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs: options.refs ?? refs, ...options.state }, options.mode ?? 'beginner'),
    getLog: ({ refs: chosen, firstParent }) => ({
      commits: commits.filter((item) => (chosen && !chosen.includes('refs/heads/side') ? item.subject !== 'Theirs' : !firstParent || item.subject !== 'Theirs')),
      hasMore: false,
    }),
    getCommit: ({ oid }) => ({ ...commits.find((item) => item.oid === oid)!, body: '', files: [], published: false, signature: null, inHead: true }),
    searchHistory: ({ query }) => ({ commits: commits.filter((item) => item.oid === query), hasMore: false }),
    ...options.handlers,
  });
  const user = show(<App view="graph" />, host);
  await screen.findByRole('listbox');
  return { host, user };
}

const rows = () => within(screen.getByRole('listbox', { name: /Commits/ })).queryAllByRole('option');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const choose = async (user: Awaited<ReturnType<typeof open>>['user'], radio: string) => {
  await user.click(button(/^Branches: /));
  await user.click(screen.getByRole('radio', { name: radio }));
  await user.click(button('Show'));
};
const last = (host: FakeHost) => host.sent('getLog').at(-1);

describe('choosing branches for the graph', () => {
  it('shows all at first, and asks for nothing more than before', async () => {
    const { host } = await open();
    expect(button('Branches: all')).toBeInTheDocument();
    expect(host.sent('getLog')).toEqual([{ limit: 300 }]);
    expect(screen.queryByRole('button', { name: 'Show all branches' })).not.toBeInTheDocument();
  });

  it('shows the current branch with its remote branch, says so, and shows all again', async () => {
    const { host, user } = await open();
    await choose(user, 'The current branch and its remote branch');
    await waitFor(() => expect(last(host)).toEqual({ limit: 300, refs: ['refs/heads/main', 'refs/remotes/origin/main'] }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByText('Only main and origin/main are shown. Other branches are hidden.')).toBeInTheDocument();
    expect(button('Branches: current')).toHaveFocus();
    await user.click(button('Show all branches'));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(last(host)).toEqual({ limit: 300 });
    expect(screen.queryByText(/Other branches are hidden/)).not.toBeInTheDocument();
  });

  it('shows the branches and tags that are ticked, with a search for long lists', async () => {
    const many = [...refs, ...Array.from({ length: 10 }, (_, index) => local(`topic-${index}`))];
    const { host, user } = await open({ refs: many });
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('radio', { name: 'Branches and tags that I choose' }));
    expect(button('Show')).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /^side/ }));
    await user.type(screen.getByRole('searchbox', { name: 'Filter branches and tags' }), 'topic-3');
    await user.click(screen.getByRole('checkbox', { name: /^topic-3/ }));
    await user.click(button('Show'));
    await waitFor(() => expect(last(host)).toEqual({ limit: 300, refs: ['refs/heads/side', 'refs/heads/topic-3'] }));
    expect(button('Branches: 2 chosen')).toBeInTheDocument();
  });

  it('takes at most 200, and says so', async () => {
    const many = Array.from({ length: 201 }, (_, index) => local(`topic-${index}`));
    const { user } = await open({ refs: many });
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('radio', { name: 'Branches and tags that I choose' }));
    await user.click(button('Choose all'));
    expect(screen.getByText('Choose at most 200. You chose 201.')).toBeInTheDocument();
    expect(button('Show')).toBeDisabled();
  });

  it('keeps the old choice when the dialog is cancelled or closed with Escape', async () => {
    const { host, user } = await open();
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('radio', { name: 'The current branch and its remote branch' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(button('Branches: all'));
    await user.click(button('Cancel'));
    expect(host.sent('getLog')).toHaveLength(1);
    expect(button('Branches: all')).toHaveFocus();
  });

  it('has no accessibility problems, with the dialog and the note', async () => {
    const { user } = await open({ mode: 'expert' });
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('radio', { name: 'Branches and tags that I choose' }));
    expect((await axe.run(screen.getByRole('dialog'), { rules: { region: { enabled: false } } })).violations).toEqual([]);
    await user.click(screen.getByRole('checkbox', { name: /^main / }));
    await user.click(button('Show'));
    await screen.findByRole('button', { name: 'Show all branches' });
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });

  it('offers the main line only to experts', async () => {
    const beginner = await open();
    await beginner.user.click(button('Branches: all'));
    expect(screen.queryByRole('checkbox', { name: 'Main line only' })).not.toBeInTheDocument();
  });

  it('shows the main line only, and says what’s left out', async () => {
    const { host, user } = await open({ mode: 'expert' });
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('checkbox', { name: 'Main line only' }));
    await user.click(button('Show'));
    await waitFor(() => expect(last(host)).toEqual({ limit: 300, firstParent: true }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByText('Only the main line of each branch is shown, without commits that came in through merges.')).toBeInTheDocument();
    expect(button('Show all commits')).toBeInTheDocument();
    expect(button('Branches: all, main line')).toBeInTheDocument();
    // Lines don’t run on to commits that aren’t listed.
    expect(document.querySelectorAll('.commit-row')).toHaveLength(3);
  });

  it('drops a branch that disappears, and shows all when none is left, saying so', async () => {
    const { host, user } = await open();
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('radio', { name: 'Branches and tags that I choose' }));
    await user.click(screen.getByRole('checkbox', { name: /^side/ }));
    await user.click(screen.getByRole('checkbox', { name: /^v1/ }));
    await user.click(button('Show'));
    await waitFor(() => expect(last(host)).toMatchObject({ refs: ['refs/heads/side', 'refs/tags/v1'] }));
    host.update(ready({ refs: refs.filter((ref) => ref.name !== 'v1') }));
    await waitFor(() => expect(last(host)).toMatchObject({ refs: ['refs/heads/side'] }));
    expect(button('Branches: 1 chosen')).toBeInTheDocument();
    host.update(ready({ refs: refs.filter((ref) => ref.name !== 'v1' && ref.name !== 'side') }));
    await screen.findByText('The branches you chose don’t exist anymore, so all of them are shown.');
    await waitFor(() => expect(last(host)).toEqual({ limit: 300 }));
    expect(button('Branches: all')).toBeInTheDocument();
    await user.click(button('Close'));
    expect(screen.queryByText(/don’t exist anymore/)).not.toBeInTheDocument();
  });

  it('follows the current branch, and gives up without one', async () => {
    const { host, user } = await open();
    await choose(user, 'The current branch and its remote branch');
    host.update(ready({ refs, head: { ...repoState().head, branch: 'side', upstream: null } }));
    await waitFor(() => expect(last(host)).toEqual({ limit: 300, refs: ['refs/heads/side'] }));
    host.update(ready({ refs, head: { ...repoState().head, branch: null } }));
    await screen.findByText('You aren’t on a branch anymore, so all of them are shown.');
  });

  it('can’t show the current branch when there’s none', async () => {
    const { user } = await open({ state: { head: { ...repoState().head, branch: null } } });
    await user.click(button('Branches: all'));
    expect(screen.getByRole('radio', { name: 'The current branch and its remote branch' })).toBeDisabled();
    expect(screen.getByText('You aren’t on a branch, so there’s no current one.')).toBeInTheDocument();
  });

  it('keeps the toolbar when nothing is left to show', async () => {
    const { user } = await open({ handlers: { getLog: ({ refs: chosen }: { refs?: string[] }) => ({ commits: chosen ? [] : commits, hasMore: false }) } });
    await choose(user, 'The current branch and its remote branch');
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(button('Show all branches')).toBeInTheDocument();
    expect(screen.queryByText(/No commits yet/)).not.toBeInTheDocument();
  });

  it('still shows a commit that’s hidden when another view asks for it', async () => {
    const { host, user } = await open();
    await choose(user, 'The current branch and its remote branch');
    await waitFor(() => expect(rows()).toHaveLength(3));
    host.send({ kind: 'show', target: { commit: OID('c') } });
    const found = await screen.findByRole('listbox', { name: 'Commits found' });
    expect(within(found).getByRole('option', { selected: true })).toHaveTextContent('Theirs');
    await screen.findByRole('complementary', { name: 'Commit details' });
  });

  it('offers to search hidden commits', async () => {
    const { host, user } = await open();
    await choose(user, 'The current branch and its remote branch');
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.type(screen.getByRole('searchbox', { name: 'Find commits' }), 'Theirs');
    await user.click(button('Search hidden commits too'));
    expect(host.sent('searchHistory')).toHaveLength(1);
  });

  it('offers no rewrite across a merge with the main line only', async () => {
    const { user } = await open({ mode: 'expert' });
    await user.click(button('Branches: all'));
    await user.click(screen.getByRole('checkbox', { name: 'Main line only' }));
    await user.click(button('Show'));
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(screen.getByRole('option', { name: /Ours/ }));
    await screen.findByRole('button', { name: 'Revert commit' });
    expect(screen.queryByRole('button', { name: /Edit from here/ })).not.toBeInTheDocument();
  });
});

describe('the words for a choice', () => {
  it('name the current branch and its remote, or nothing without a branch', () => {
    expect(currentRefs(repoState())).toEqual(['refs/heads/main', 'refs/remotes/origin/main']);
    expect(currentRefs(repoState({ head: { ...repoState().head, upstreamGone: true } }))).toEqual(['refs/heads/main']);
    expect(currentRefs(repoState({ head: { ...repoState().head, branch: null } }))).toEqual([]);
  });

  it('shorten long lists', () => {
    expect(listNames(['refs/heads/a'])).toBe('a');
    expect(listNames(['refs/heads/a', 'refs/tags/b'])).toBe('a and b');
    expect(listNames(['refs/heads/a', 'refs/heads/b', 'refs/heads/c'])).toBe('a, b and c');
    expect(listNames(['refs/heads/a', 'refs/heads/b', 'refs/heads/c', 'refs/heads/d'])).toBe('a, b and 2 more');
    expect(filterLabel({ show: 'chosen', refs: ['x', 'y'], firstParent: true })).toBe('Branches: 2 chosen, main line');
  });
});
