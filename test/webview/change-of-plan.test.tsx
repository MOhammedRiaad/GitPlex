import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, Connection, FileChange, ProjectSetup, Remote } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const problems = async () => (await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id);

describe('changes that were put aside', () => {
  it('are mentioned until they come back', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ inProgress: 'merge', aside: true }) });
    show(<App view="sidebar" />, host);
    const text = /The changes you had before are put aside/;
    expect(await screen.findByText(text)).toBeInTheDocument();
    host.update(ready({ inProgress: 'merge' }));
    expect(screen.queryByText(text)).toBeNull();
  });
});

describe('testing a connection', () => {
  const gone = { ok: false as const, problem: 'Not here.' };
  const setup = (remotes: Remote[]): ProjectSetup => ({
    identity: { ok: true, value: { name: 'Ada', email: 'ada@example.com', own: false } },
    remotes: { ok: true, value: remotes },
    submodules: gone,
    folders: gone,
    largeFiles: gone,
    hooks: gone,
    signing: gone,
    preferences: gone,
    space: gone,
  });
  const origin = { name: 'origin', url: 'https://example.com/a.git', hasPassword: false, pushUrl: null };
  const good: Connection = { reads: true, pushes: true, problem: null, advice: [], details: '' };
  const open = async (answers: (Connection | null | Error | Promise<Connection>)[], remotes = [origin]) => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready(),
      getSetup: () => setup(remotes),
      testConnection: async () => {
        const answer = await answers.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const user = show(<App view="setup" />, host);
    return { host, user, list: within(await screen.findByRole('list', { name: 'Remotes' })) };
  };

  it('says that everything works', async () => {
    let finish: (result: Connection) => void = () => undefined;
    const { host, user, list } = await open([new Promise<Connection>((resolve) => (finish = resolve))]);
    await user.click(list.getByRole('button', { name: 'Test origin' }));
    expect(list.getByRole('status')).toHaveTextContent('Testing the connection. If a window opens, sign in there.');
    expect(list.getByRole('button', { name: 'Test origin' })).toBeDisabled();
    finish(good);
    expect(await list.findByText('The connection to origin works. You can get commits and upload yours.')).toBeInTheDocument();
    expect(host.sent('testConnection')).toEqual([{ remote: 'origin' }]);
    expect(await problems()).toEqual([]);
  });

  it('says what’s wrong, what to do and what Git said', async () => {
    const { user, list } = await open([
      { ...good, pushes: false, problem: 'The server said no.', advice: ['Ask the owner.', 'Try again.'], details: 'remote: 403' },
      { ...good, pushes: false },
    ]);
    await user.click(list.getByRole('button', { name: 'Test origin' }));
    expect(await list.findByText('You can get commits from there, but not upload yours. The server said no.')).toBeInTheDocument();
    expect(list.getAllByRole('listitem').map((item) => item.textContent).slice(-2)).toEqual(['Ask the owner.', 'Try again.']);
    await user.click(list.getByText('What Git said'));
    expect(list.getByText('remote: 403')).toHaveAttribute('tabindex', '0');
    expect(await problems()).toEqual([]);
    // Another try starts from nothing.
    await user.click(list.getByRole('button', { name: 'Test origin' }));
    expect(await list.findByText('The connection to origin works. Make a commit to test uploading too.')).toBeInTheDocument();
    expect(list.queryByText(/The server said no/)).toBeNull();
  });

  it('says nothing about a test that was cancelled, and reports one that couldn’t run', async () => {
    const { user, list } = await open([null, new Error('Git is gone.')]);
    await user.click(list.getByRole('button', { name: 'Test origin' }));
    await waitFor(() => expect(list.getByRole('button', { name: 'Test origin' })).toBeEnabled());
    expect(list.getByRole('status')).toBeEmptyDOMElement();
    await user.click(list.getByRole('button', { name: 'Test origin' }));
    expect(await screen.findByText('Git is gone.')).toBeInTheDocument();
  });
});

describe('some files of a commit', () => {
  const older = commit({ oid: OID('b'), subject: 'Both', parents: [] });
  const files: FileChange[] = [{ path: 'a.ts', kind: 'added' }, { path: 'b.ts', kind: 'modified' }, { path: 'c.ts', kind: 'renamed', origPath: 'd.ts' }];
  const openCommit = async (inHead: boolean, changed = files) => {
    const details: CommitDetails = { ...older, body: 'Why', files: changed, published: false, inHead, signature: null };
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready(),
      getLog: () => ({ commits: [commit(), older], hasMore: false }),
      getCommit: () => details,
      plan: ({ operation }) =>
        operation.type === 'pickFiles' && operation.paths.length === 0 ? { ok: false, problem: 'Choose the files.' } : { ok: true, plan: plan(), needsConfirm: false },
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: /Both/ }));
    await user.click(await screen.findByText('More actions'));
    return { host, user };
  };
  const dialog = async () => within(await screen.findByRole('dialog'));

  it('can be reverted', async () => {
    const { host, user } = await openCommit(true);
    await user.click(screen.getByRole('button', { name: 'Revert only some files' }));
    const form = await dialog();
    expect(form.getByRole('heading', { name: 'Revert some files of a commit' })).toBeInTheDocument();
    expect(await form.findByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(form.queryByText('Choose the files.')).toBeNull();
    await user.click(form.getByRole('checkbox', { name: /c\.ts/ }));
    await user.click(form.getByRole('checkbox', { name: /a\.ts/ }));
    expect(form.getByLabelText('Message')).toHaveValue(`Revert part of "Both"\n\nThis takes back some of the changes from commit ${OID('b')}.`);
    expect(await problems()).toEqual([]);
    await user.click(await form.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([
      { type: 'pickFiles', commit: OID('b'), paths: ['a.ts', 'c.ts'], reverse: true, as: 'commit', message: `Revert part of "Both"\n\nThis takes back some of the changes from commit ${OID('b')}.` },
    ]);
  });

  it('can be copied, also without a commit', async () => {
    const { host, user } = await openCommit(false);
    await user.click(screen.getByRole('button', { name: 'Copy only some files' }));
    const form = await dialog();
    expect(form.getByRole('heading', { name: 'Copy some files of a commit' })).toBeInTheDocument();
    expect(form.getByLabelText('Message')).toHaveValue('Both\n\nWhy');
    await user.click(form.getByRole('checkbox', { name: /b\.ts/ }));
    await user.selectOptions(form.getByLabelText('What to do with the changes'), 'changes');
    expect(form.queryByLabelText('Message')).toBeNull();
    await user.click(await form.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toMatchObject([{ paths: ['b.ts'], reverse: false, as: 'changes' }]);
  });

  it('aren’t offered for a commit with only one', async () => {
    await openCommit(true, files.slice(0, 1));
    expect(screen.queryByRole('button', { name: /only some files/ })).toBeNull();
  });
});
