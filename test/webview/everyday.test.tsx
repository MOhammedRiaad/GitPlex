import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, OperationRequest, ProjectSetup, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

type Handlers = ConstructorParameters<typeof FakeHost>[0];
const asks: Handlers = { ...agreeable, plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true }) };
const noProblems = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations).toEqual([]);
};
const commits = ['a', 'b', 'c'].map((name, index) => commit({ oid: OID(name), parents: index === 2 ? [] : [OID('bc'[index]!)], subject: `Commit ${name}` }));

async function graph(name: string, { repo = {}, published = false, handlers = {} }: { repo?: Partial<RepoState>; published?: boolean; handlers?: Handlers } = {}) {
  const details = (oid: string): CommitDetails => ({ ...commits.find((item) => item.oid === oid)!, body: '', files: [{ path: 'a', kind: 'added' }], published, inHead: true, signature: null });
  const host = new FakeHost({ ...asks, getState: () => ready({ remotes: ['origin'], ...repo }), getLog: () => ({ commits, hasMore: false }), getCommit: ({ oid }) => details(oid), ...handlers });
  const user = show(<App view="graph" />, host);
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
  await screen.findByRole('heading', { name: '1 file changed' });
  await user.click(screen.getByText('More actions'));
  return { host, user };
}

/** Opens a dialog that was asked for elsewhere, such as from the Explorer. */
async function opened(operation: OperationRequest, handlers: Handlers = {}) {
  const host = new FakeHost({ ...asks, getState: () => ready(), ...handlers });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('region', { name: 'Branches' });
  host.send({ kind: 'openOperation', operation });
  return { host, user, dialog: within(await screen.findByRole('dialog')) };
}

describe('pushing up to a commit', () => {
  it('is offered for older commits that aren’t on the remote', async () => {
    const { host, user } = await graph('Commit b');
    await user.click(screen.getByRole('button', { name: 'Push up to here' }));
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'push', force: false, upTo: OID('b') }]));
  });

  it.each([
    ['the latest commit', 'Commit a', {}],
    ['one that’s on the remote', 'Commit b', { published: true }],
    ['a project without a remote', 'Commit b', { repo: { remotes: [] } }],
  ])('isn’t offered for %s', async (_, name, options) => {
    await graph(name, options);
    expect(screen.queryByRole('button', { name: 'Push up to here' })).not.toBeInTheDocument();
  });
});

describe('branches built on commits that change', () => {
  const stacked = (names: string[]): Handlers => ({ plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Go', stacked: names }), needsConfirm: true }) });

  it('can come along', async () => {
    const { host, user } = await graph('Commit b', { handlers: stacked(['one', 'two']) });
    await user.click(screen.getByRole('button', { name: 'Change the author' }));
    const box = await screen.findByRole('checkbox', { name: 'Take other branches along: one, two' });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/built on these commits/);
    await noProblems();
    await user.click(box);
    // It stays while the next plan is made.
    expect(screen.getByRole('checkbox', { name: /Take other branches along/ })).toBeChecked();
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toMatchObject([{ type: 'changeAuthor', along: true }]));
  });

  it('are counted when there are many', async () => {
    const { user } = await graph('Commit b', { handlers: stacked(['a', 'b', 'c', 'd', 'e']) });
    await user.click(screen.getByRole('button', { name: /^Edit from here/ }));
    expect(await screen.findByRole('checkbox', { name: 'Take other branches along: a, b, c, 2 more' })).toBeInTheDocument();
  });

  it('aren’t mentioned when there are none', async () => {
    const { user } = await graph('Commit b', { handlers: stacked([]) });
    await user.click(screen.getByRole('button', { name: 'Change the author' }));
    await screen.findByRole('button', { name: 'Go' });
    expect(screen.queryByRole('checkbox', { name: /along/ })).not.toBeInTheDocument();
  });
});

describe('letting a command find what broke', () => {
  const bisect: RepoState['bisect'] = { start: 'main', terms: { bad: 'bad', good: 'good' }, bad: OID('a'), good: [OID('9')], skipped: [], current: commit(), suspects: 7, checksLeft: 3, result: null };

  it('asks for the command, and shows what it said when it couldn’t run', async () => {
    const host = new FakeHost({
      ...asks,
      getState: () => ready({ bisect }),
      plan: ({ operation }) => (operation.type === 'bisectRun' && operation.command ? { ok: true, plan: plan({ confirmLabel: 'Run it' }), needsConfirm: true } : { ok: false, problem: 'Enter a command.' }),
      execute: () => ({ status: 'failed', message: 'The command couldn’t run.', output: 'npn: not found', details: 'x' }),
    });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Let a command answer' }));
    const field = await screen.findByLabelText('Command');
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.queryByText('Enter a command.')).not.toBeInTheDocument();
    await noProblems();
    await user.type(field, 'npn test');
    await user.click(await screen.findByRole('button', { name: 'Run it' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'bisectRun', command: 'npn test' }]));
    expect(await screen.findByText('npn: not found')).toBeInTheDocument();
  });

  it('isn’t offered before Git has both ends', async () => {
    const host = new FakeHost({ ...asks, getState: () => ready({ bisect: { ...bisect, suspects: 0 } }) });
    show(<App view="sidebar" />, host);
    await screen.findByText(/needs one version that works/);
    expect(screen.queryByRole('button', { name: 'Let a command answer' })).not.toBeInTheDocument();
  });
});

describe('files', () => {
  it('get a new name, starting from the old one', async () => {
    const { host, user, dialog } = await opened(
      { type: 'renameFile', path: 'src/a.ts', to: 'src/a.ts' },
      { plan: ({ operation }) => (operation.type === 'renameFile' && operation.to === operation.path ? { ok: false, problem: 'That’s the name it already has.' } : { ok: true, plan: plan({ confirmLabel: 'Rename' }), needsConfirm: true }) },
    );
    const field = dialog.getByLabelText('New name for src/a.ts');
    expect(field).toHaveValue('src/a.ts');
    expect(dialog.queryByText(/already has/)).not.toBeInTheDocument();
    await noProblems();
    await user.clear(field);
    await user.type(field, 'src/A.ts');
    await user.click(await dialog.findByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'renameFile', path: 'src/a.ts', to: 'src/A.ts' }]));
  });

  it('get the same line endings from the setup page', async () => {
    const gone = { ok: false as const, problem: 'Not here.' };
    const setup: ProjectSetup = { identity: gone, remotes: gone, submodules: gone, folders: gone, largeFiles: gone, hooks: gone, signing: gone, preferences: gone, space: gone };
    const host = new FakeHost({ ...asks, getState: () => ready(), getSetup: () => setup });
    const user = show(<App view="setup" />, host);
    const part = within(await screen.findByRole('region', { name: 'Line endings' }));
    await noProblems();
    await user.click(part.getByRole('button', { name: 'Fix line endings' }));
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'fixLineEndings' }]));
  });
});
