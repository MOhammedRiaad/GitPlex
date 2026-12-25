import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const unstaged = [
  { path: 'logs/app.log', kind: 'untracked' as const },
  { path: 'known.txt', kind: 'modified' as const },
  { path: '.gitignore', kind: 'untracked' as const },
];
const confirm = { plan: () => ({ ok: true as const, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true }) };
const sidebar = (state: Partial<RepoState>, mode: 'beginner' | 'expert' = 'beginner', handlers = {}) => {
  const host = new FakeHost({ ...agreeable, ...confirm, getState: () => ready(state, mode), ...handlers });
  return { host, user: show(<App view="sidebar" />, host) };
};
const dialog = async () => within(await screen.findByRole('dialog'));
const isAccessible = async () => expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);

describe('ignoring a new file', () => {
  it('offers ways to describe it, and only for new files', async () => {
    const { host, user } = sidebar({ unstaged });
    await user.click(await screen.findByRole('button', { name: 'Ignore app.log' }));
    expect(screen.queryByRole('button', { name: 'Ignore known.txt' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ignore .gitignore' })).not.toBeInTheDocument();
    const form = await dialog();
    const choice = form.getByLabelText('What to ignore');
    expect(within(choice).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Only this file', 'Every .log file', 'Every file named app.log', 'Everything in logs',
    ]);
    expect(form.queryByLabelText('For whom')).not.toBeInTheDocument();
    await user.selectOptions(choice, 'Every .log file');
    await isAccessible();
    await user.click(await form.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'ignore', path: 'logs/app.log', pattern: '*.log', shared: true }]));
  });

  it('lets experts keep the rule to themselves', async () => {
    const { host, user } = sidebar({ unstaged }, 'expert');
    await user.click(await screen.findByRole('button', { name: 'Ignore app.log' }));
    const form = await dialog();
    await user.selectOptions(form.getByLabelText('For whom'), 'Only this computer');
    await user.click(await form.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'ignore', path: 'logs/app.log', pattern: '/logs/app.log', shared: false }]));
  });

  it('explains names that no list can hold', async () => {
    const { user } = sidebar({ unstaged: [{ path: 'a\nb', kind: 'untracked' }] }, 'beginner', {
      plan: () => ({ ok: false, problem: 'A list of ignored files can’t hold this name.' }),
    });
    await user.click(await screen.findByRole('button', { name: /^Ignore a/ }));
    expect(await (await dialog()).findByText(/can’t hold this name/)).toBeVisible();
  });
});

describe('moving commits to a new branch', () => {
  const commits = [commit({ subject: 'Newest' }), commit({ oid: OID('b'), subject: 'Mine too' }), commit({ oid: OID('c'), subject: 'Shared' })];
  const older = { commits, suggested: null, oldestLocal: OID('b') };

  it('starts with the oldest commit that nobody else has', async () => {
    const { host, user } = sidebar({}, 'beginner', {
      getOlderCommits: () => older,
      plan: ({ operation }: { operation: { name?: string } }) => (operation.name ? confirm.plan() : { ok: false, problem: 'Enter a branch name.' }),
    });
    await screen.findByRole('heading', { name: 'project' });
    host.send({ kind: 'openOperation', operation: { type: 'moveCommits', commit: '', name: '' } });
    const form = await dialog();
    await waitFor(() => expect(form.getByLabelText('First commit to move')).toHaveValue(OID('b')));
    expect(form.getByText('Every newer commit moves too.')).toBeVisible();
    expect(form.queryByText(/lines you staged/)).not.toBeInTheDocument();
    await isAccessible();
    await user.type(form.getByLabelText('Name for the new branch'), 'topic');
    await user.click(await form.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'moveCommits', commit: OID('b'), name: 'topic' }]));
  });

  const open = async (details: Partial<CommitDetails>, state: Partial<RepoState> = {}, handlers = {}) => {
    const host = new FakeHost({
      ...agreeable, ...confirm, ...handlers,
      getState: () => ready(state),
      getLog: () => ({ commits, hasMore: false }),
      getOlderCommits: () => older,
      getCommit: () => ({ ...commits[1]!, body: '', files: [], published: false, inHead: true, signature: null, ...details }),
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByText('Mine too'));
    await user.click(await screen.findByText('More actions'));
    return { host, user };
  };

  it('starts from a commit in the graph', async () => {
    const { user, host } = await open({});
    await user.click(screen.getByRole('button', { name: 'Move to a new branch' }));
    const form = await dialog();
    await user.type(form.getByLabelText('Name for the new branch'), 'x');
    await user.click(await form.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'moveCommits', commit: OID('b'), name: 'x' }]));
  });

  it.each<[string, Partial<CommitDetails>, Partial<RepoState>]>([
    ['on other branches', { inHead: false }, {}],
    ['at the very start', { parents: [] }, {}],
  ])('isn’t offered for commits %s', async (_where, details, state) => {
    await open(details, state);
    expect(screen.queryByRole('button', { name: 'Move to a new branch' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save as a patch' })).toBeInTheDocument();
  });

  it('can’t save a merge as a patch', async () => {
    await open({ parents: [OID('c'), OID('d')] });
    expect(screen.queryByRole('button', { name: 'Save as a patch' })).not.toBeInTheDocument();
  });

  it('saves a commit as a patch, and says when that fails', async () => {
    const { host, user } = await open({}, {}, {
      savePatch: () => {
        throw new Error('There’s nothing to save.');
      },
    });
    await user.click(screen.getByRole('button', { name: 'Save as a patch' }));
    expect(host.sent('savePatch')).toEqual([{ source: { last: OID('b'), after: null } }]);
    expect(await screen.findByText('There’s nothing to save.')).toBeVisible();
  });
});

describe('applying a patch', () => {
  it('is a link for experts, and a menu entry for everyone', async () => {
    const { host, user } = sidebar({}, 'expert');
    await user.click(await screen.findByRole('button', { name: 'Apply a patch' }));
    expect(host.sent('choosePatch')).toEqual([{}]);
    host.update(ready({}, 'beginner'));
    expect(screen.queryByRole('button', { name: 'Apply a patch' })).not.toBeInTheDocument();
  });

  it('asks whether to keep the commits', async () => {
    const { host, user } = sidebar({});
    await screen.findByRole('heading', { name: 'project' });
    host.send({ kind: 'openOperation', operation: { type: 'applyPatch', file: '/tmp/a.patch', as: 'commits' } });
    const form = await dialog();
    await isAccessible();
    await user.selectOptions(form.getByLabelText('How to add it'), 'As changes to commit myself');
    await user.click(await form.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'applyPatch', file: '/tmp/a.patch', as: 'changes' }]));
  });
});
