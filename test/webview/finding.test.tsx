import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { BisectState, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

type Handlers = ConstructorParameters<typeof FakeHost>[0];
async function sidebar(state: Partial<RepoState> = {}, handlers: Handlers = {}, mode: 'beginner' | 'expert' = 'beginner') {
  const host = new FakeHost({ ...agreeable, getState: () => ready(state, mode), ...handlers });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('region', { name: 'Branches' });
  return { host, user };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const region = (name: string) => within(screen.getByRole('region', { name }));
const noViolations = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  expect(violations.map((violation) => violation.id)).toEqual([]);
};

const bisect: BisectState = {
  start: 'main',
  terms: { bad: 'bad', good: 'good' },
  bad: OID('a'),
  good: [OID('9')],
  skipped: [],
  current: commit({ oid: OID('5'), subject: 'Middle one' }),
  suspects: 7,
  checksLeft: 3,
  result: null,
};

describe('finding a broken commit', () => {
  it('asks one question about the version you have now', async () => {
    const { host, user } = await sidebar({ bisect });
    const finder = region('Finding the broken commit');
    expect(finder.getByText('Middle one')).toBeInTheDocument();
    expect(finder.getByText('7 commits could be the cause. About 3 more checks.')).toBeInTheDocument();
    expect(screen.queryByText(/looking at a commit/)).not.toBeInTheDocument();
    // There's no commit box, because commits made here would be lost.
    expect(screen.queryByRole('region', { name: 'Commit' })).not.toBeInTheDocument();
    await user.click(finder.getByRole('button', { name: 'It works' }));
    await user.click(finder.getByRole('button', { name: 'It’s broken' }));
    await user.click(finder.getByRole('button', { name: 'Can’t tell' }));
    await user.click(finder.getByRole('button', { name: 'Stop and go back to main' }));
    expect(host.executed()).toEqual([
      { type: 'bisectMark', answer: 'good' },
      { type: 'bisectMark', answer: 'bad' },
      { type: 'bisectMark', answer: 'skip' },
      { type: 'bisectReset' },
    ]);
    await noViolations();
  });

  it('shows the commit it found', async () => {
    const { host, user } = await sidebar({ bisect: { ...bisect, start: OID('c'), result: [commit({ oid: OID('7'), subject: 'Oops' })] } });
    expect(screen.getByRole('heading', { name: 'This commit broke it' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'It works' })).not.toBeInTheDocument();
    await user.click(button('Show Oops in the graph'));
    expect(host.sent('openGraph')).toEqual([{ target: { commit: OID('7') } }]);
    expect(button('Stop and go back to ccccccc')).toBeInTheDocument();
    await noViolations();
  });

  it('says when skipped versions make it impossible to tell', async () => {
    const result = [commit({ oid: OID('7'), subject: 'One' }), commit({ oid: OID('8'), subject: 'Two' })];
    await sidebar({ bisect: { ...bisect, result } });
    expect(screen.getByRole('heading', { name: 'One of these 2 commits broke it' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /in the graph/ })).toHaveLength(2);
  });

  it('copes with a search that was only half started in a terminal', async () => {
    await sidebar({ bisect: { ...bisect, bad: null, good: [], suspects: 0, checksLeft: 0 } });
    expect(screen.getByText(/needs one version that works/)).toBeInTheDocument();
  });

  it('asks for a version when it starts from the command palette', async () => {
    const { host, user } = await sidebar({}, {
      plan: ({ operation }) =>
        operation.type === 'bisectStart' && !operation.good
          ? { ok: false, problem: 'Enter a version.' }
          : (agreeable.plan!({ operation }) as never),
    });
    host.send({ kind: 'openOperation', operation: { type: 'bisectStart', good: '' } });
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    // Nothing was typed yet, so there's nothing to complain about.
    expect(dialog.queryByText(/Enter a version/)).not.toBeInTheDocument();
    const field = dialog.getByRole('textbox', { name: 'A version that still worked' });
    // A whole commit ID must not make the field disappear.
    await user.type(field, OID('b'));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
    expect(field).toHaveValue(OID('b'));
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'bisectStart', good: OID('b') }]);
  });
});

describe('folders', () => {
  const folder = { commit: OID('a'), main: false, current: false, locked: false, missing: false };
  const worktrees = [
    { ...folder, path: '/work/shop', name: 'shop', branch: 'main', main: true, current: true },
    { ...folder, path: '/work/shop-login', name: 'shop-login', branch: 'feature' },
    { ...folder, path: '/work/shop-old', name: 'shop-old', branch: null, missing: true },
  ];

  it('stay out of the way until there’s more than one', async () => {
    await sidebar();
    expect(screen.queryByRole('region', { name: 'Folders' })).not.toBeInTheDocument();
  });

  it('open in a new window, and can be removed', async () => {
    const { host, user } = await sidebar({ worktrees });
    const folders = region('Folders');
    await user.click(folders.getByRole('button', { name: /^shop-login/ }));
    await user.click(folders.getByRole('button', { name: /^shopmain/ }));
    expect(host.sent('openWorktree')).toEqual([{ path: '/work/shop-login' }]);
    expect(folders.getByRole('button', { name: /this folder is gone/ })).toBeDisabled();
    expect(folders.queryByRole('button', { name: 'Remove folder shop' })).not.toBeInTheDocument();
    await user.click(folders.getByRole('button', { name: 'Remove folder shop-old' }));
    expect(host.executed()).toEqual([{ type: 'removeWorktree', path: '/work/shop-old' }]);
    await noViolations();
  });

  it('say so when one can’t be opened', async () => {
    const { user } = await sidebar({ worktrees }, {
      openWorktree: () => {
        throw new Error('That folder doesn’t exist anymore.');
      },
    });
    await user.click(region('Folders').getByRole('button', { name: /^shop-login/ }));
    expect(await screen.findByText('That folder doesn’t exist anymore.')).toBeInTheDocument();
  });

  it('change what a branch that’s open there offers', async () => {
    const { host, user } = await sidebar({ worktrees, refs: [local('main'), local('feature'), local('other')] });
    const branches = region('Branches');
    await user.click(branches.getByRole('button', { name: /^feature/ }));
    expect(host.sent('openWorktree')).toEqual([{ path: '/work/shop-login' }]);
    expect(host.executed()).toEqual([]);
    expect(branches.queryByRole('button', { name: 'Delete feature' })).not.toBeInTheDocument();
    expect(branches.queryByRole('button', { name: 'Open feature in its own folder' })).not.toBeInTheDocument();
    expect(branches.getByRole('button', { name: 'Delete other' })).toBeInTheDocument();
  });

  it('start from a branch, with a name of your choice', async () => {
    const { host, user } = await sidebar();
    await user.click(button('Open feature in its own folder'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('textbox', { name: 'Name for the new branch' })).not.toBeInTheDocument();
    await user.type(dialog.getByRole('textbox', { name: 'Folder name (optional)' }), 'mine');
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'addWorktree', branch: 'feature', create: false, folder: 'mine' }]);
  });

  it('can come with a new branch', async () => {
    const { host, user } = await sidebar({ worktrees });
    await user.click(button('New folder'));
    const dialog = within(await screen.findByRole('dialog'));
    const name = dialog.getByRole('textbox', { name: 'Name for the new branch' });
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, 'idea');
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'addWorktree', branch: 'idea', create: true, folder: '' }]);
  });
});

it('opens the lines of a file, but only of files that have some', async () => {
  const { host, user } = await sidebar({
    staged: [{ path: 'src/a.ts', kind: 'added' }],
    unstaged: [
      { path: 'src/a.ts', kind: 'modified' },
      { path: 'lib', kind: 'modified', submodule: true },
      { path: 'link', kind: 'typechange' },
      { path: 'nested/', kind: 'untracked' },
    ],
  });
  await user.click(region('Staged').getByRole('button', { name: 'Choose lines in a.ts' }));
  await user.click(region('Not staged').getByRole('button', { name: 'Choose lines in a.ts' }));
  expect(host.sent('openLines')).toEqual([
    { path: 'src/a.ts', side: 'staged' },
    { path: 'src/a.ts', side: 'unstaged' },
  ]);
  expect(screen.getAllByRole('button', { name: /Choose lines/ })).toHaveLength(2);
});
