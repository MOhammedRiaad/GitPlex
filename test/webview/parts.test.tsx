import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, DiffLine, FileChange, FileDiff, RepoState } from '../../src/shared/types';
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
  const openCommit = async (changed: FileChange[], diff: FileDiff | null = null) => {
    const details: CommitDetails = { ...older, body: 'Why', files: changed, published: false, inHead: true, signature: null };
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready(),
      getLog: () => ({ commits: [commit(), older], hasMore: false }),
      getCommit: () => details,
      getCommitDiff: () => {
        if (!diff) throw new Error('Git is gone.');
        return diff;
      },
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

  it('isn’t offered for a commit without files', async () => {
    await openCommit([]);
    expect(screen.getByRole('button', { name: 'Tag this commit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Split this commit' })).toBeNull();
  });

  const line = (kind: DiffLine['kind'], text: string, at: number): DiffLine => ({
    kind,
    text,
    oldLine: kind === 'added' ? null : at,
    newLine: kind === 'deleted' ? null : at,
  });
  const diff: FileDiff = {
    status: 'lines',
    id: 'f'.repeat(16),
    hunks: [{ heading: '', lines: [line('context', 'top', 1), line('deleted', 'old', 2), line('added', 'new', 2), line('added', 'more', 3)] }],
  };
  const split = { type: 'splitCommit', commit: OID('b'), first: '', second: 'Both\n\nWhy' };
  const lastPlan = (host: FakeHost) => host.sent('plan').at(-1)!.operation;

  it('takes only some lines of a file, and goes back to all or none', async () => {
    const { host, user } = await openCommit([{ path: 'a.ts', kind: 'added' }, { path: 'b.ts', kind: 'modified' }], diff);
    await user.click(screen.getByRole('button', { name: 'Split this commit' }));
    const dialog = await openDialog();
    const file = dialog.getByRole<HTMLInputElement>('checkbox', { name: /b\.ts/ });
    const open = dialog.getByRole('button', { name: 'Choose lines of b.ts' });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await user.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    const lines = within(await dialog.findByRole('region', { name: 'Lines of b.ts for the first commit' }));
    expect(host.sent('getCommitDiff')).toEqual([{ commit: OID('b'), path: 'b.ts' }]);

    await user.click(lines.getByRole('checkbox', { name: 'Added line 3: more' }));
    await user.click(lines.getByRole('checkbox', { name: 'Deleted line 2: old' }));
    expect(file.indeterminate).toBe(true);
    expect(file.closest('label')).toHaveTextContent('b.ts only 2 lines Modified');
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
    await waitFor(() =>
      expect(lastPlan(host)).toEqual({ ...split, paths: ['b.ts'], lines: [{ path: 'b.ts', diff: 'f'.repeat(16), lines: [1, 3] }] }),
    );

    // Ticking a part takes all of it, and every line shows that.
    await user.click(file);
    expect(file.indeterminate).toBe(false);
    expect(lines.getByRole('checkbox', { name: 'Added line 2: new' })).toBeChecked();
    await waitFor(() => expect(lastPlan(host)).toEqual({ ...split, paths: ['b.ts'] }));
    await user.click(lines.getByRole('checkbox', { name: 'Choose all of part 1' }));
    expect(file).not.toBeChecked();
    await waitFor(() => expect(lastPlan(host)).toEqual({ ...split, paths: [] }));

    await user.click(open);
    expect(dialog.queryByRole('region', { name: /Lines of b\.ts/ })).toBeNull();
  });

  it('remembers the lines of one file while another is open', async () => {
    const { host, user } = await openCommit([{ path: 'a.ts', kind: 'added' }, { path: 'b.ts', kind: 'modified' }], diff);
    await user.click(screen.getByRole('button', { name: 'Split this commit' }));
    const dialog = await openDialog();
    for (const path of ['b.ts', 'a.ts']) {
      await user.click(dialog.getByRole('button', { name: `Choose lines of ${path}` }));
      await user.click(await dialog.findByRole('checkbox', { name: 'Added line 2: new' }));
    }
    await waitFor(() =>
      expect(lastPlan(host)).toEqual({
        ...split,
        paths: ['a.ts', 'b.ts'],
        lines: ['b.ts', 'a.ts'].map((path) => ({ path, diff: 'f'.repeat(16), lines: [2] })),
      }),
    );
    await user.click(dialog.getByRole('button', { name: 'Choose lines of b.ts' }));
    expect(await dialog.findByRole('checkbox', { name: 'Added line 2: new' })).toBeChecked();
    expect(dialog.getByRole('checkbox', { name: 'Added line 3: more' })).not.toBeChecked();
  });

  it('goes straight to the lines of a single file', async () => {
    const { host, user } = await openCommit([{ path: 'b.ts', kind: 'modified' }], diff);
    await user.click(screen.getByRole('button', { name: 'Split this commit' }));
    const dialog = await openDialog();
    expect(dialog.queryByRole('list', { name: 'Files for the first commit' })).toBeNull();
    await user.click(await dialog.findByRole('checkbox', { name: 'Added line 2: new' }));
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([
      { ...split, paths: ['b.ts'], lines: [{ path: 'b.ts', diff: 'f'.repeat(16), lines: [2] }] },
    ]);
  });

  it.each([
    [{ status: 'unsupported', reason: 'This file isn’t text.' } as const, 'This file isn’t text.'],
    [{ status: 'none' } as const, 'This file isn’t in the commit.'],
    [null, 'Git is gone.'],
  ])('says why there are no lines to choose', async (answer, message) => {
    const { user } = await openCommit([{ path: 'b.ts', kind: 'modified' }], answer);
    await user.click(screen.getByRole('button', { name: 'Split this commit' }));
    expect(await (await openDialog()).findByText(message)).toBeInTheDocument();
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
