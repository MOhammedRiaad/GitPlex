import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { ConflictFile, ConflictPlace, FileChange, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const place = (overrides: Partial<ConflictPlace> = {}): ConflictPlace => ({
  line: 3,
  before: ['above'],
  ours: ['mine'],
  base: null,
  theirs: ['yours'],
  after: ['below'],
  ...overrides,
});
const id = '0123456789abcdef';
const file: FileChange = { path: 'src/app.ts', kind: 'conflicted', conflict: 'both-changed' };
const sides = { ours: 'main', theirs: 'login' };
const two: ConflictFile = { status: 'places', id, places: [place(), place({ line: 9, ours: [], theirs: ['more'], base: ['old'] })] };

async function open(conflict: ConflictFile | (() => ConflictFile) = two, state: Partial<RepoState> = {}) {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ inProgress: 'merge', conflicted: [file], sides, ...state }),
    getConflict: () => (typeof conflict === 'function' ? conflict() : conflict),
  });
  const user = show(<App view="conflict" target={{ root: '/project', path: file.path }} />, host);
  await screen.findByRole('heading', { name: /app\.ts/ });
  return { host, user };
}
const group = async (name: RegExp) => within(await screen.findByRole('group', { name }));
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('settling a conflict', () => {
  it('sends one choice for each place, and can resolve the file at once', async () => {
    const { host, user } = await open();
    const [first, second] = [await group(/Place 1 of 2/), await group(/Place 2 of 2/)];
    expect(button('Resolve file')).toBeDisabled();
    expect(screen.getByText(/0 of 2 places decided/)).toHaveAttribute('role', 'status');
    expect(first.getByRole('region', { name: /version from main/ })).toHaveTextContent('mine');
    expect(second.getByText('These lines aren’t in this version.')).toBeVisible();
    await user.click(first.getByRole('radio', { name: 'Use login' }));
    expect(button('Save 1 of 2 places')).toBeEnabled();
    await user.click(second.getByRole('radio', { name: 'Use both, login first' }));
    expect(screen.getByText('Every place is decided.')).toBeVisible();
    await user.click(button('Resolve file'));
    expect(host.executed()).toEqual([
      { type: 'resolvePlaces', path: file.path, conflict: id, choices: ['theirs', 'theirs-ours'] },
    ]);
  });

  it('leaves places for later, and forgets choices only once they’re saved', async () => {
    let conflict = two;
    const { host, user } = await open(() => conflict);
    const second = await group(/Place 2 of 2/);
    await user.click(second.getByRole('radio', { name: 'Use main' }));
    await user.click(second.getByRole('button', { name: 'Decide later' }));
    expect(button('Resolve file')).toBeDisabled();
    await user.click(second.getByRole('radio', { name: 'Use main' }));

    // Someone settled the first place in the editor. The choice for the other one still counts.
    conflict = { status: 'places', id: 'f'.repeat(16), places: [place({ line: 5, ours: [], theirs: ['more'] })] };
    host.update(ready({ inProgress: 'merge', conflicted: [file], sides }));
    const only = await group(/Place 1 of 1/);
    expect(only.getByRole('radio', { name: 'Use main' })).toBeChecked();
    await user.click(button('Resolve file'));
    expect(host.executed()).toEqual([{ type: 'resolvePlaces', path: file.path, conflict: 'f'.repeat(16), choices: ['ours'] }]);
    await waitFor(() => expect(only.getByRole('radio', { name: 'Use main' })).not.toBeChecked());
  });

  it('keeps two places with the same content apart', async () => {
    const { host, user } = await open({ status: 'places', id, places: [place(), place({ line: 9 })] });
    await user.click((await group(/Place 2 of 2/)).getByRole('radio', { name: 'Use both, main first' }));
    await user.click(button('Save 1 of 2 places'));
    expect(host.executed()).toMatchObject([{ choices: [null, 'ours-theirs'] }]);
  });

  it('takes one side everywhere, and shows the version before both changes', async () => {
    const { host, user } = await open();
    await user.click(await screen.findByRole('button', { name: 'All from login' }));
    const second = await group(/Place 2 of 2/);
    await user.click(second.getByText('Before both changes'));
    expect(second.getByRole('region', { name: /before both changes/ })).toHaveTextContent('old');
    await user.click(button('Resolve file'));
    expect(host.executed()).toMatchObject([{ choices: ['theirs', 'theirs'] }]);
    await user.click(button('Edit it yourself'));
    expect(host.sent('openDiff')).toEqual([{ path: file.path, side: 'conflicted' }]);
  });

  it('keeps the choices when saving fails', async () => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ conflicted: [file], sides: null }),
      getConflict: () => ({ status: 'places', id, places: [place({ base: [] })] }),
      execute: () => ({ status: 'failed', message: 'No room.' }),
    });
    const user = show(<App view="conflict" target={{ root: '/project', path: file.path }} />, host);
    const only = await group(/Place 1 of 1/);
    await user.click(only.getByRole('radio', { name: 'Use your version' }));
    await user.click(button('Resolve file'));
    expect(await screen.findByText('No room.')).toBeVisible();
    expect(only.getByRole('radio', { name: 'Use your version' })).toBeChecked();
    expect(only.getByText('These lines are new on both sides.')).toBeInTheDocument();
  });

  it('goes on with the next file, and then with the merge', async () => {
    const { host, user } = await open();
    host.update(ready({ inProgress: 'merge', conflicted: [{ ...file, path: 'b.txt' }], sides }));
    await user.click(await screen.findByRole('button', { name: 'Next: b.txt' }));
    expect(host.sent('openConflict')).toEqual([{ path: 'b.txt' }]);
    host.update(ready({ inProgress: 'merge' }));
    await user.click(await screen.findByRole('button', { name: 'Go on with the merge' }));
    expect(host.executed()).toEqual([{ type: 'continue' }]);
    host.update(ready());
    expect(await screen.findByText('This file has no conflicts anymore.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Go on/ })).not.toBeInTheDocument();
  });

  it('offers what’s possible when there are no places', async () => {
    const first = await open({ status: 'unmarked' });
    await first.user.click(await screen.findByRole('button', { name: 'Mark as resolved' }));
    expect(first.host.executed()).toEqual([{ type: 'stage', paths: [file.path] }]);
  });

  it('offers whole sides when a file can’t be shown', async () => {
    const gone: FileChange = { ...file, conflict: 'deleted-there' };
    const { host, user } = await open({ status: 'unsupported', reason: 'Not text.' }, { conflicted: [gone] });
    expect(await screen.findByText('Not text.')).toBeVisible();
    await user.click(button('Delete the file, as in login'));
    await user.click(button('Use main'));
    expect(host.executed()).toEqual([
      { type: 'resolve', paths: [file.path], side: 'theirs' },
      { type: 'resolve', paths: [file.path], side: 'ours' },
    ]);
  });

  it('says when something is wrong or about another repository', async () => {
    await open(() => {
      throw new Error('Broken.');
    });
    expect(await screen.findByText('Broken.')).toBeVisible();
    const host = new FakeHost({ getState: () => ready({ root: '/other' }) });
    show(<App view="conflict" target={{ root: '/project', path: file.path }} />, host);
    expect(await screen.findByText(/in another repository/)).toBeVisible();
  });

  it('trusts the file over a list that’s a moment old', async () => {
    await open({ status: 'none' });
    expect(await screen.findByText('This file has no conflicts anymore.')).toBeVisible();
  });

  it('has no accessibility problems', async () => {
    await open();
    await group(/Place 1 of 2/);
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});
