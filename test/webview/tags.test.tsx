import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, remote, tag } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const main = local('main', { isHead: true, upstream: 'origin/main' });
const openSidebar = (repo: Partial<RepoState>) => {
  const host = new FakeHost({ ...agreeable, getState: () => ready(repo) });
  return { host, user: show(<App view="sidebar" />, host) };
};

describe('tags in the sidebar', () => {
  it('put the highest version first', async () => {
    openSidebar({ refs: [main, tag('v1.9'), tag('v1.10'), tag('v1.2')] });
    const list = await screen.findByRole('list', { name: 'Tags' });
    expect(within(list).getAllByTitle(/in the graph/).map((item) => item.textContent)).toEqual(['v1.10', 'v1.9', 'v1.2']);
  });

  it('lead to the commit, and can be pushed and deleted', async () => {
    const { host, user } = openSidebar({ refs: [main, tag('v1')] });
    await user.click(await screen.findByTitle('Show v1 in the graph'));
    expect(host.sent('openGraph')).toEqual([{ target: { commit: OID('a') } }]);
    await user.click(screen.getByRole('button', { name: 'Push v1' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'pushTag', tag: 'v1' }]));
    await user.click(screen.getByRole('button', { name: 'Delete v1' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByLabelText('Delete it on the remote too'));
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'deleteTag', tag: 'v1', onRemote: true } }));
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    await waitFor(() => expect(host.executed()).toHaveLength(2));
  });

  it('don’t offer the remote when there’s none', async () => {
    const { host, user } = openSidebar({ refs: [main, tag('v1')], remotes: [] });
    await user.click(await screen.findByRole('button', { name: 'Delete v1' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'deleteTag', tag: 'v1' }]));
    expect(screen.queryByRole('button', { name: 'Push v1' })).toBeNull();
  });

  it('can be found among many', async () => {
    const { user } = openSidebar({ refs: [main, ...Array.from({ length: 60 }, (_, index) => tag(`v${index}`))] });
    const list = await screen.findByRole('list', { name: 'Tags' });
    expect(within(list).getAllByTitle(/in the graph/)).toHaveLength(50);
    expect(screen.getByText(/These are the first 50/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Filter tags'), 'v5');
    expect(within(list).getAllByTitle(/in the graph/)).toHaveLength(11);
    await user.type(screen.getByLabelText('Filter tags'), 'x');
    expect(screen.getByText('No tag matches “v5x”.')).toBeInTheDocument();
  });

  it('stay out of the way when there are none', async () => {
    openSidebar({ refs: [main] });
    await screen.findByRole('region', { name: 'Branches' });
    expect(screen.queryByRole('region', { name: 'Tags' })).toBeNull();
  });
});

describe('remotes in the sidebar', () => {
  it('get offered when there’s none', async () => {
    const { user } = openSidebar({ remotes: [], refs: [main] });
    await user.click(await screen.findByRole('button', { name: 'Connect to a remote' }));
    expect(await screen.findByRole('dialog', { name: /Connect|Do it/ })).toBeInTheDocument();
  });

  it('let you delete a branch there', async () => {
    const { host, user } = openSidebar({ refs: [main, remote('origin/old')] });
    await user.click(await screen.findByRole('button', { name: 'Delete origin/old on the remote' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'deleteRemoteBranch', branch: 'origin/old' }]));
  });
});

describe('a commit in the graph', () => {
  const older = commit({ oid: OID('b'), subject: 'Older', parents: [] });
  const openGraph = async (mode: 'beginner' | 'expert' = 'beginner') => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({}, mode),
      getLog: () => ({ commits: [commit(), older], hasMore: false }),
      getCommit: (): CommitDetails => ({ ...older, body: '', files: [], published: false, inHead: true, signature: null }),
      getLineHistory: () => ({ commits: [older], hasMore: false }),
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: /Older/ }));
    await screen.findByText('More actions');
    return { host, user };
  };

  it('can get a tag', async () => {
    const { host, user } = await openGraph();
    await user.click(screen.getByRole('button', { name: 'Tag this commit' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Tag name'), 'v1');
    await user.type(dialog.getByLabelText('Message (optional)'), 'Hi');
    await waitFor(() =>
      expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'createTag', name: 'v1', commit: OID('b'), message: 'Hi' } }),
    );
  });

  it.each([
    ['beginner', 3],
    ['expert', 4],
  ] as const)('can become the end of the branch (%s)', async (mode, choices) => {
    const { host, user } = await openGraph(mode);
    await user.click(screen.getByRole('button', { name: 'Move main here' }));
    const select = within(await screen.findByRole('dialog')).getByLabelText('What to keep');
    expect(within(select).getAllByRole('option')).toHaveLength(choices);
    await user.selectOptions(select, 'staged');
    await waitFor(() =>
      expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'moveBranch', commit: OID('b'), keep: 'staged' } }),
    );
  });

  it('shows the history of lines that another tab asks for', async () => {
    const { host, user } = await openGraph();
    const lines = { path: 'src/app.ts', commit: OID('b'), from: 2, to: 4 };
    host.send({ kind: 'show', target: { lines } });
    expect(await screen.findByText('1 commit for “lines 2 to 4 of app.ts”')).toBeInTheDocument();
    expect(host.sent('getLineHistory')).toEqual([{ lines }]);
    await user.click(screen.getByRole('button', { name: 'Back to the graph' }));
    expect(screen.getByRole('listbox', { name: 'Commits' })).toBeInTheDocument();
  });
});

it('merging offers to put commits on top instead', async () => {
  const { host, user } = openSidebar({ refs: [main, local('feature')] });
  await user.click(await screen.findByRole('button', { name: 'Merge feature into the current branch' }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.selectOptions(dialog.getByLabelText('How to combine'), 'rebase');
  await waitFor(() =>
    expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'merge', source: 'feature', strategy: 'rebase' } }),
  );
  expect(plan().risk).toBe('safe');
});
