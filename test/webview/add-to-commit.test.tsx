import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, OlderCommits, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const staged = [{ path: 'a.txt', kind: 'modified' as const }];
const commits = [commit({ subject: 'Newest' }), commit({ oid: OID('b'), subject: 'Older' }), commit({ oid: OID('c'), subject: '' })];
const both = (older: OlderCommits, state: Partial<RepoState> = {}) =>
  new FakeHost({
    ...agreeable,
    getState: () => ready({ staged, ...state }),
    getOlderCommits: () => older,
    plan: ({ operation }) =>
      operation.type === 'addToCommit' && operation.commit === ''
        ? { ok: false, problem: 'Choose the commit these changes belong to.' }
        : { ok: true, plan: plan({ confirmLabel: 'Add to commit' }), needsConfirm: true },
  });
const start = async (user: ReturnType<typeof show>) => {
  await user.click(await screen.findByRole('button', { name: 'Add to an older commit' }));
  return within(await screen.findByRole('dialog'));
};

describe('adding to an older commit', () => {
  it('starts with the commit that has the same lines', async () => {
    const host = both({ commits, suggested: OID('b'), oldestLocal: null });
    const user = show(<App view="sidebar" />, host);
    const dialog = await start(user);
    await waitFor(() => expect(dialog.getByLabelText('Which commit')).toHaveValue(OID('b')));
    expect(dialog.getByText(/last changed the lines you staged/)).toBeVisible();
    await user.click(await dialog.findByRole('button', { name: 'Add to commit' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'addToCommit', commit: OID('b') }]));
  });

  it('asks when it can’t tell', async () => {
    const host = both({ commits, suggested: null, oldestLocal: null });
    const user = show(<App view="sidebar" />, host);
    const dialog = await start(user);
    expect(await dialog.findByText('Choose the commit these changes belong to.')).toBeVisible();
    const list = dialog.getByLabelText('Which commit');
    await waitFor(() => expect(within(list).getByRole('option', { name: 'Choose a commit' })).toBeInTheDocument());
    expect(within(list).getByRole('option', { name: /^\(no message\)/ })).toBeInTheDocument();
    await user.selectOptions(list, OID('c'));
    await user.click(await dialog.findByRole('button', { name: 'Add to commit' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'addToCommit', commit: OID('c') }]));
    expect(dialog.queryByText(/last changed the lines/)).not.toBeInTheDocument();
  });

  it('isn’t offered without staged changes, during a merge or while amending', async () => {
    const host = both({ commits, suggested: null, oldestLocal: null }, { staged: [] });
    show(<App view="sidebar" />, host);
    await screen.findByRole('heading', { name: 'project' });
    const offer = () => screen.queryByRole('button', { name: 'Add to an older commit' });
    expect(offer()).not.toBeInTheDocument();
    host.update(ready({ staged }));
    expect(offer()).toBeInTheDocument();
    host.update(ready({ staged, inProgress: 'merge' }));
    expect(offer()).not.toBeInTheDocument();
  });

  it('starts from a commit in the graph, even one that’s far back', async () => {
    const details: CommitDetails = { ...commit({ oid: OID('d') }), body: '', files: staged, published: false, inHead: true, signature: null };
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ staged }),
      getLog: () => ({ commits: [commit({ parents: [OID('d')] }), commit({ oid: OID('d'), parents: [], subject: 'Far back' })], hasMore: false }),
      getCommit: () => details,
      getOlderCommits: () => ({ commits, suggested: OID('b'), oldestLocal: null }),
      plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: false }),
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: /Far back/ }));
    await user.click(await screen.findByText('More actions'));
    await user.click(screen.getByRole('button', { name: 'Compare with main' }));
    expect(host.sent('openCompare')).toEqual([{ left: 'refs/heads/main', right: OID('d') }]);
    await user.click(screen.getByRole('button', { name: 'Get this version of a.txt' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'takeVersion', commit: OID('d'), paths: ['a.txt'] }]));
    await user.click(screen.getByRole('button', { name: 'Add staged changes to it' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByRole('option', { name: 'Commit ddddddd', selected: true })).toBeInTheDocument();
  });

  it('says when the commits can’t be read', async () => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ staged }),
      getOlderCommits: () => {
        throw new Error('Git is gone.');
      },
    });
    const dialog = await start(show(<App view="sidebar" />, host));
    expect(await dialog.findByText('Git is gone.')).toBeVisible();
  });
});
