import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, OperationRequest, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, OID, repoState } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

type Handlers = ConstructorParameters<typeof FakeHost>[0];
const asks: Handlers = { ...agreeable, plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true }) };
const noProblems = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations).toEqual([]);
};

async function sidebar(repo: Partial<RepoState>, mode: 'beginner' | 'expert' = 'beginner', handlers: Handlers = agreeable) {
  const host = new FakeHost({ ...handlers, getState: () => ready(repo, mode) });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('region', { name: 'Branches' });
  return { host, user };
}

describe('a rebase that stopped at a commit', () => {
  const stopped = (moved = false): Partial<RepoState> => ({
    inProgress: 'rebase',
    head: { ...repoState().head, branch: null },
    editing: { subject: 'Add login', moved },
    sides: { ours: 'a', theirs: 'b', step: { current: 2, total: 5 } },
  });

  it('says what to do, and has no way to skip', async () => {
    const { host, user } = await sidebar(stopped());
    const banner = within(screen.getByRole('region', { name: 'Changing a commit' }));
    expect(banner.getByText('Stopped at “Add login”.')).toBeInTheDocument();
    expect(banner.getByText(/That’s commit 2 of 5\. Change your files now\./)).toBeInTheDocument();
    expect(screen.queryByText(/looking at a commit/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Skip/ })).not.toBeInTheDocument();
    await noProblems();
    await user.click(banner.getByRole('button', { name: 'Continue' }));
    await user.click(banner.getByRole('button', { name: 'Abort rebase' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'continue' }, { type: 'abort' }]));
  });

  it('allows a commit of its own', async () => {
    const { host, user } = await sidebar({ ...stopped(true), unstaged: [{ path: 'a', kind: 'modified' }] });
    expect(screen.getByText(/You made another commit since/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Commit message'), 'Between');
    await user.click(screen.getByRole('button', { name: 'Stage all and commit' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'commit', message: 'Between', amend: false, all: true }]));
  });

  it('lets experts amend, but nobody during other rebases', async () => {
    const { host } = await sidebar(stopped(), 'expert');
    expect(screen.getByRole('checkbox', { name: 'Amend the last commit' })).toBeInTheDocument();
    host.update(ready({ inProgress: 'rebase' }, 'expert'));
    expect(screen.queryByLabelText('Commit message')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip this commit' })).toBeInTheDocument();
  });

  it('starts from a commit in the graph', async () => {
    const commits = ['a', 'b', 'c'].map((name, index) => commit({ oid: OID(name), parents: index === 2 ? [] : [OID('bc'[index]!)], subject: `Commit ${name}` }));
    const details = (oid: string): CommitDetails => ({ ...commits.find((item) => item.oid === oid)!, body: '', files: [{ path: 'a', kind: 'added' }], published: false, inHead: true, signature: null });
    const host = new FakeHost({ ...asks, getState: () => ready(), getLog: () => ({ commits, hasMore: false }), getCommit: ({ oid }) => details(oid) });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: /Commit b/ }));
    await screen.findByRole('heading', { name: '1 file changed' });
    await user.click(screen.getByText('More actions'));
    await user.click(screen.getByRole('button', { name: 'Stop here to change files' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('combobox', { name: 'What to do with Commit b' })).toHaveDisplayValue('Stop to change its files');
    await noProblems();
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() =>
      expect(host.executed()).toEqual([
        { type: 'rebase', base: OID('c'), items: [{ commit: OID('b'), action: 'edit' }, { commit: OID('a'), action: 'pick' }] },
      ]),
    );
    // The latest commit can just be amended.
    await user.click(screen.getByRole('option', { name: /Commit a/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop here to change files' })).not.toBeInTheDocument());
  });
});

describe('files kept to yourself', () => {
  it('are offered for changed files only', async () => {
    const { host, user } = await sidebar({
      unstaged: [{ path: 'conf/local.json', kind: 'modified' }, { path: 'new', kind: 'untracked' }, { path: 'gone', kind: 'deleted' }, { path: 'half', kind: 'modified' }, { path: 'lib', kind: 'modified', submodule: true }],
      staged: [{ path: 'half', kind: 'modified' }],
    });
    expect(screen.getAllByRole('button', { name: /^Keep changes to/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Keep changes to local.json to yourself' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'keepToYourself', path: 'conf/local.json', keep: true }]));
  });

  it.each<[string, Partial<RepoState>]>([
    ['with hidden folders', { sparse: true }],
    ['during a merge', { inProgress: 'merge' }],
  ])('aren’t offered %s', async (_, repo) => {
    await sidebar({ unstaged: [{ path: 'a', kind: 'modified' }], ...repo });
    expect(screen.queryByRole('button', { name: /^Keep changes to/ })).not.toBeInTheDocument();
  });

  it('stay listed, so that nobody forgets them', async () => {
    const { host, user } = await sidebar({ kept: ['conf/local.json'] });
    const section = within(screen.getByRole('region', { name: 'Kept to yourself' }));
    await noProblems();
    await user.click(section.getByRole('button', { name: /^Modified\b.*local\.json/ }));
    expect(host.sent('openDiff')).toEqual([{ path: 'conf/local.json', side: 'unstaged' }]);
    await user.click(section.getByRole('button', { name: 'Show your changes to local.json again' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'keepToYourself', path: 'conf/local.json', keep: false }]));
    host.update(ready({ kept: [] }));
    expect(screen.queryByRole('region', { name: 'Kept to yourself' })).not.toBeInTheDocument();
  });
});

describe('getting a pull request', () => {
  it('takes a number or a link, and a remote when there are several', async () => {
    const { host, user } = await sidebar({ remotes: ['origin', 'upstream'] }, 'beginner', asks);
    await user.click(screen.getByRole('button', { name: 'Get a pull request' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Get a pull request|Do it/ }));
    await user.type(dialog.getByLabelText('Number or link'), '12');
    await user.selectOptions(dialog.getByLabelText('Where it is'), 'upstream');
    await noProblems();
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'getPullRequest', which: '12', remote: 'upstream' } }));
    await user.selectOptions(dialog.getByLabelText('Where it is'), '');
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'getPullRequest', which: '12' } }));
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'getPullRequest', which: '12' }]));
  });

  it('doesn’t ask where with one remote, and isn’t there without any', async () => {
    const { host, user } = await sidebar({}, 'beginner', asks);
    await user.click(screen.getByRole('button', { name: 'Get a pull request' }));
    await screen.findByRole('dialog');
    expect(screen.queryByLabelText('Where it is')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    host.update(ready({ remotes: [] }));
    expect(screen.queryByRole('button', { name: 'Get a pull request' })).not.toBeInTheDocument();
  });
});

describe('pulling with a rebase', () => {
  it('can take other branches along', async () => {
    const handlers: Handlers = {
      ...asks,
      plan: ({ operation }: { operation: OperationRequest }) => ({ ok: true, needsConfirm: true, plan: plan({ confirmLabel: 'Go', stacked: operation.type === 'pull' && operation.strategy === 'rebase' ? ['part'] : [] }) }),
    };
    const { host, user } = await sidebar({}, 'beginner', handlers);
    await user.click(screen.getByRole('button', { name: /^Pull/ }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.selectOptions(dialog.getByLabelText('How to combine'), 'rebase');
    await user.click(await dialog.findByRole('checkbox', { name: 'Take other branches along: part' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Go' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'pull', strategy: 'rebase', along: true }]));
  });
});

describe('backups', () => {
  it('can be opened without a project', async () => {
    let fails = true;
    const host = new FakeHost({
      getState: () => ({ status: 'none', hasFolder: false }),
      openBackup: () => {
        if (fails) throw new Error('“x” isn’t a backup from Git.');
        return null;
      },
    });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Open a backup' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('isn’t a backup from Git');
    await noProblems();
    fails = false;
    await user.click(screen.getByRole('button', { name: 'Open a backup' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(host.sent('openBackup')).toHaveLength(2);
  });
});
