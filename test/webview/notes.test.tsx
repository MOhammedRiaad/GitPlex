import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, CommitSummary, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, repoState } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const commits: CommitSummary[] = [commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newest' }), commit({ oid: OID('b'), parents: [], subject: 'Oldest' })];

async function open(options: { note?: Partial<CommitDetails>; state?: Partial<RepoState>; mode?: 'beginner' | 'expert'; noted?: string[]; handlers?: object } = {}) {
  const { note = {}, state = {}, mode = 'beginner', noted = [], handlers = {} } = options;
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs: [local('main')], ...state }, mode),
    getLog: () => ({ commits, hasMore: false }),
    getNotedCommits: () => noted,
    getCommit: ({ oid }) => ({ ...commits.find((c) => c.oid === oid)!, body: '', files: [], published: true, inHead: true, signature: null, ...note }),
    ...handlers,
  });
  const user = show(<App view="graph" />, host);
  await waitFor(() => expect(screen.queryByText(/Looking|Loading/)).not.toBeInTheDocument());
  return { host, user };
}

const select = async (user: Awaited<ReturnType<typeof open>>['user'], name: string) => {
  await user.click(screen.getByText(name));
  return within(await screen.findByRole('complementary', { name: 'Commit details' })).findByRole('region', { name: 'Note' });
};

describe('notes in the graph', () => {
  it('marks commits that have one, and asks only when there are notes', async () => {
    const { host } = await open({ state: { notes: 'x' }, noted: [OID('b')] });
    const rows = await waitFor(() => {
      const all = within(screen.getByRole('listbox')).getAllByRole('option');
      expect(all[1]).toHaveTextContent('Has a note');
      return all;
    });
    expect(rows[0]).not.toHaveTextContent('Has a note');
    expect(host.sent('getNotedCommits')).toHaveLength(1);
  });

  it('doesn’t ask without any notes', async () => {
    const { host } = await open();
    expect(host.sent('getNotedCommits')).toEqual([]);
  });

  it('shows the history when the marks can’t be read', async () => {
    await open({ state: { notes: 'x' }, handlers: { getNotedCommits: () => Promise.reject(new Error('No.')) } });
    expect(screen.getByText('Newest')).toBeInTheDocument();
    expect(screen.queryByText('Has a note')).toBeNull();
  });
});

describe('the note of a commit', () => {
  it('is added from the panel, with a sentence that says what it is', async () => {
    const { host, user } = await open({ handlers: { plan: () => ({ ok: true, plan: plan(), needsConfirm: false }) } });
    const section = within(await select(user, 'Newest'));
    await user.click(section.getByRole('button', { name: 'Add a note' }));
    expect(section.getByText(/without changing the commit, so it also works for pushed commits/)).toBeInTheDocument();
    expect(section.getByRole('button', { name: 'Save note' })).toBeDisabled();
    await user.type(section.getByRole('textbox', { name: 'Note' }), '-n “x”');
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id)).toEqual([]);
    await user.click(section.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'setNote', commit: OID('a'), text: '-n “x”' }]));
    await waitFor(() => expect(section.queryByRole('textbox')).toBeNull());
  });

  it('keeps what was typed when the user says no', async () => {
    const { user } = await open({ handlers: { plan: () => ({ ok: true, plan: plan(), needsConfirm: true }) } });
    const section = within(await select(user, 'Newest'));
    await user.click(section.getByRole('button', { name: 'Add a note' }));
    await user.type(section.getByRole('textbox', { name: 'Note' }), 'draft');
    await user.click(section.getByRole('button', { name: 'Save note' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(section.getByRole('textbox', { name: 'Note' })).toHaveValue('draft');
  });

  it('is shown, changed and removed, and says what rewriting does', async () => {
    const { host, user } = await open({ note: { note: 'Reviewed\nby Ada\n' } });
    const section = within(await select(user, 'Newest'));
    expect(section.getByText(/Reviewed/)).toBeInTheDocument();
    expect(section.getByText(/usually starts without it/)).toBeInTheDocument();
    await user.click(section.getByRole('button', { name: 'Change the note' }));
    expect(section.getByRole('textbox', { name: 'Note' })).toHaveValue('Reviewed\nby Ada');
    await user.click(section.getByRole('button', { name: 'Cancel' }));
    await user.click(section.getByRole('button', { name: 'Remove the note' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'setNote', commit: OID('a'), text: '' }]));
  });

  it('says why notes can’t be shown', async () => {
    const { user } = await open({ note: { noteProblem: 'Git can’t read the notes here.' } });
    await user.click(screen.getByText('Newest'));
    expect(await screen.findByText('Git can’t read the notes here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull();
  });

  it('can be shared in Expert mode only', async () => {
    const beginner = await open({ state: { notes: 'x' } });
    await select(beginner.user, 'Newest');
    expect(screen.queryByRole('button', { name: /notes from/ })).toBeNull();
  });

  it('is sent and fetched with each remote', async () => {
    const { host, user } = await open({ mode: 'expert', state: { notes: 'x', remotes: ['origin', 'fork'] } });
    const section = within(await select(user, 'Newest'));
    const remote = section.getByRole('combobox', { name: 'Share notes with' });
    expect(remote).toHaveValue('origin');
    await user.selectOptions(remote, 'fork');
    await user.click(section.getByRole('button', { name: 'Send notes' }));
    await user.selectOptions(remote, 'origin');
    await user.click(section.getByRole('button', { name: 'Get notes' }));
    await waitFor(() =>
      expect(host.executed()).toEqual([
        { type: 'pushNotes', remote: 'fork' },
        { type: 'getNotes', remote: 'origin' },
      ]),
    );
  });

  it('can’t be sent without any, and needs a remote', async () => {
    const { user } = await open({ mode: 'expert', state: { remotes: repoState().remotes } });
    const section = within(await select(user, 'Newest'));
    expect(section.queryByRole('button', { name: /Send notes/ })).toBeNull();
    expect(section.getByRole('button', { name: 'Get notes from origin' })).toBeInTheDocument();
  });
});
