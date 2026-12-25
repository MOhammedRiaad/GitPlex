import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, FileChange, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const files: FileChange[] = [
  { path: 'src/b.ts', kind: 'modified' },
  { path: 'new.txt', kind: 'untracked' },
];
const openSidebar = (repo: Partial<RepoState>, handlers = {}) => {
  const host = new FakeHost({ ...agreeable, getState: () => ready(repo), ...handlers });
  return { host, user: show(<App view="sidebar" />, host) };
};
const openDialog = async () => within(await screen.findByRole('dialog'));

describe('stashing chosen files', () => {
  it('lists every changed file once, and sends what’s ticked', async () => {
    const { host, user } = openSidebar({
      staged: [{ path: 'a.ts', kind: 'renamed', origPath: 'old.ts' }, files[0]!],
      unstaged: [...files, { path: 'nested/', kind: 'untracked' }],
    });
    await user.click(await screen.findByRole('button', { name: 'Stash changes' }));
    const dialog = await openDialog();
    expect(dialog.queryByRole('list', { name: 'Files to put aside' })).toBeNull();
    await user.selectOptions(dialog.getByLabelText('What to put aside'), 'chosen');
    const list = within(dialog.getByRole('list', { name: 'Files to put aside' }));
    expect(list.getAllByRole('checkbox').map((box) => box.closest('label')!.textContent)).toEqual([
      'old.ts → a.ts Renamed',
      'new.txt New',
      'src/b.ts Modified',
    ]);
    await user.click(list.getByRole('checkbox', { name: /src\/b\.ts/ }));
    await user.click(list.getByRole('checkbox', { name: /a\.ts/ }));
    await user.click(list.getByRole('checkbox', { name: /new\.txt/ }));
    await user.click(list.getByRole('checkbox', { name: /new\.txt/ }));
    expect(dialog.getByText('2 of 3')).toBeInTheDocument();
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'stash', message: '', untracked: true, paths: ['a.ts', 'src/b.ts'] }]);
  });

  it('forgets the choice when everything should go after all', async () => {
    const { host, user } = openSidebar({ unstaged: files });
    await user.click(await screen.findByRole('button', { name: 'Stash changes' }));
    const dialog = await openDialog();
    const what = dialog.getByLabelText('What to put aside');
    await user.selectOptions(what, 'chosen');
    await user.click(dialog.getByRole('checkbox', { name: /new\.txt/ }));
    await user.selectOptions(what, 'everything');
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'stash', message: '', untracked: true }]);
  });

  it('doesn’t complain before a file is ticked, and offers no choice for one file', async () => {
    const { host, user } = openSidebar({ unstaged: files }, { plan: () => ({ ok: false, problem: 'Choose at least one file.' }) });
    await user.click(await screen.findByRole('button', { name: 'Stash changes' }));
    const dialog = await openDialog();
    await user.selectOptions(dialog.getByLabelText('What to put aside'), 'chosen');
    await waitFor(() => expect(host.sent('plan').at(-1)).toMatchObject({ operation: { paths: [] } }));
    expect(dialog.queryByText('Choose at least one file.')).toBeNull();
    expect(dialog.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    host.update(ready({ unstaged: [files[0]!] }));
    await user.click(screen.getByRole('button', { name: 'Stash changes' }));
    expect(within((await openDialog()).getByLabelText('What to put aside')).getAllByRole('option')).toHaveLength(2);
  });
});

describe('splitting a commit', () => {
  const older = commit({ oid: OID('b'), subject: 'Both', parents: [] });
  const openCommit = async (changed: FileChange[]) => {
    const details: CommitDetails = { ...older, body: 'Why', files: changed, published: false, inHead: true, signature: null };
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready(),
      getLog: () => ({ commits: [commit(), older], hasMore: false }),
      getCommit: () => details,
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: /Both/ }));
    await user.click(await screen.findByText('More actions'));
    return { host, user };
  };

  it('asks which files come first, and starts from the original message', async () => {
    const { host, user } = await openCommit([{ path: 'a.ts', kind: 'added' }, { path: 'b.ts', kind: 'modified' }]);
    await user.click(screen.getByRole('button', { name: 'Split this commit' }));
    const dialog = await openDialog();
    expect(dialog.getByLabelText(/Message for the second commit/)).toHaveValue('Both\n\nWhy');
    await user.click(dialog.getByRole('checkbox', { name: /b\.ts/ }));
    await user.type(dialog.getByLabelText('Message for the first commit'), 'Only b{Enter}{Enter}More');
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([
      { type: 'splitCommit', commit: OID('b'), paths: ['b.ts'], first: 'Only b\n\nMore', second: 'Both\n\nWhy' },
    ]);
  });

  it('isn’t offered for a single file', async () => {
    await openCommit([{ path: 'a.ts', kind: 'added' }]);
    expect(screen.getByRole('button', { name: 'Tag this commit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Split this commit' })).toBeNull();
  });
});

describe('pushing all tags', () => {
  it('is there for more than one tag and a remote', async () => {
    const { host, user } = openSidebar({ refs: [local('main'), tag('v1'), tag('v2')] });
    await user.click(await screen.findByRole('button', { name: 'Push all tags' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'pushAllTags' }]));
    host.update(ready({ refs: [local('main'), tag('v1')] }));
    expect(screen.queryByRole('button', { name: 'Push all tags' })).toBeNull();
    host.update(ready({ refs: [local('main'), tag('v1'), tag('v2')], remotes: [] }));
    expect(screen.queryByRole('button', { name: 'Push all tags' })).toBeNull();
  });
});
