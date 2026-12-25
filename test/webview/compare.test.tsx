import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Comparison, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, remote, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const comparison = (overrides: Partial<Comparison> = {}): Comparison => ({
  left: commit(),
  right: commit({ oid: OID('c') }),
  related: true,
  from: OID('d'),
  onlyLeft: { items: [commit({ subject: 'Mine' })], total: 1 },
  onlyRight: { items: [commit({ oid: OID('c'), subject: 'Theirs' }), commit({ oid: OID('e'), subject: '' })], total: 102 },
  files: [
    { path: 'src/new.ts', origPath: 'src/old.ts', kind: 'renamed' },
    { path: 'gone.ts', kind: 'deleted' },
  ],
  ...overrides,
});
const refs = [local('main', { isHead: true }), local('feature'), remote('origin/main'), tag('v1')];

async function open(result: Partial<Comparison> = {}, target: { left?: string; right?: string } = {}, state: Partial<RepoState> = {}) {
  const host = new FakeHost({ ...agreeable, getState: () => ready({ refs, ...state }), getComparison: () => comparison(result) });
  const versions = { root: '/project', left: 'refs/heads/main', right: 'refs/heads/feature', ...target };
  const user = show(<App view="compare" target={versions} />, host);
  await screen.findByRole('heading', { name: 'Compare' });
  return { host, user };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('comparing', () => {
  it('says how two branches differ, and leads to every commit and file', async () => {
    const { host, user } = await open();
    expect(await screen.findByText('feature has 102 commits that main doesn’t, and is missing 1 commit from there.')).toBeVisible();
    const theirs = within(screen.getByRole('list', { name: 'Only in feature' }));
    expect(theirs.getByText('and 100 more')).toBeVisible();
    expect(theirs.getByText('(no message)')).toBeVisible();
    await user.click(theirs.getByRole('button', { name: /Theirs/ }));
    expect(host.sent('openGraph')).toEqual([{ target: { commit: OID('c') } }]);

    await user.click(button(/Renamed: ?new/));
    await user.click(button(/Deleted: ?gone/));
    expect(host.sent('openDiff')).toEqual([
      { path: 'src/new.ts', origPath: 'src/old.ts', commit: OID('c'), from: OID('d') },
      { path: 'gone.ts', commit: OID('c'), from: OID('d') },
    ]);
    // There’s nothing to get where the file was deleted.
    expect(screen.queryByRole('button', { name: /From feature, get gone/ })).not.toBeInTheDocument();
    await user.click(button('Save 102 commits as a patch'));
    expect(host.sent('savePatch')).toEqual([{ source: { last: OID('c'), after: OID('a') } }]);
    await user.click(button('From feature, get new.ts'));
    await user.click(button('Merge feature into main'));
    expect(host.executed()).toEqual([{ type: 'takeVersion', commit: OID('c'), paths: ['src/new.ts'] }]);
    expect(await screen.findByRole('dialog', { name: 'Do it' })).toBeVisible();
  });

  it('compares other versions, the other way around and in full', async () => {
    const { host, user } = await open();
    await user.click(await screen.findByRole('button', { name: 'Every difference' }));
    expect(await screen.findByText('Everything that would change if main became feature.')).toBeVisible();
    await user.click(button('Changed in feature'));
    await user.click(button('Swap'));
    await waitFor(() => expect(screen.getByLabelText('What’s new in')).toHaveValue('refs/heads/main'));
    await user.selectOptions(screen.getByLabelText('Compared with'), 'v1');
    await screen.findByText(/main has 102 commits that v1 doesn’t/);
    expect(host.sent('getComparison')).toEqual([
      { left: 'refs/heads/main', right: 'refs/heads/feature', whole: false },
      { left: 'refs/heads/main', right: 'refs/heads/feature', whole: true },
      { left: 'refs/heads/main', right: 'refs/heads/feature', whole: false },
      { left: 'refs/heads/feature', right: 'refs/heads/main', whole: false },
      { left: 'refs/tags/v1', right: 'refs/heads/main', whole: false },
    ]);
    // Only the branch you’re on can take in another one.
    expect(screen.queryByRole('button', { name: /^Merge/ })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('What’s new in'), 'origin/main');
    await waitFor(() => expect(host.sent('getComparison').at(-1)).toMatchObject({ right: 'refs/remotes/origin/main' }));
    await user.selectOptions(screen.getByLabelText('Compared with'), 'origin/main');
    expect(screen.getByText('Choose two different versions to compare.')).toBeVisible();
  });

  it.each<[string, Partial<Comparison>]>([
    ['feature and main have the same commits.', { onlyLeft: { items: [], total: 0 }, onlyRight: { items: [], total: 0 }, files: [] }],
    ['feature has nothing that main doesn’t. It’s 1 commit behind.', { onlyRight: { items: [], total: 0 } }],
    ['feature has 102 commits that main doesn’t, and nothing is missing in it.', { onlyLeft: { items: [], total: 0 } }],
    ['feature and main have no history in common.', { related: false }],
  ])('explains: %s', async (text, result) => {
    await open(result);
    expect(await screen.findByText(text)).toBeVisible();
    if (result.files) expect(screen.getByText('No file is different.')).toBeVisible();
    // Without shared history there’s no point where they split.
    if (result.related === false) expect(screen.queryByRole('group', { name: 'Which differences' })).not.toBeInTheDocument();
  });

  it('shows a commit by its short ID, and what went wrong', async () => {
    const host = new FakeHost({
      getState: () => ready({ refs }),
      getComparison: () => {
        throw new Error('It doesn’t exist anymore.');
      },
    });
    show(<App view="compare" target={{ root: '/project', left: 'refs/heads/main', right: OID('f') }} />, host);
    expect(await screen.findByText('It doesn’t exist anymore.')).toBeVisible();
    expect(screen.getByRole('option', { name: 'fffffff', selected: true })).toBeInTheDocument();
  });

  it('belongs to one repository', async () => {
    const host = new FakeHost({ getState: () => ready({ root: '/other' }) });
    show(<App view="compare" target={{ root: '/project', left: 'a', right: 'b' }} />, host);
    expect(await screen.findByText(/about another repository/)).toBeVisible();
  });

  it('starts from a branch in the sidebar', async () => {
    const host = new FakeHost({ getState: () => ready({ refs: [...refs, remote('origin/topic')] }) });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Compare feature with the current branch' }));
    await user.click(button('Compare origin/topic with the current branch'));
    expect(host.sent('openCompare')).toEqual([
      { left: 'refs/heads/main', right: 'refs/heads/feature' },
      { left: 'refs/heads/main', right: 'refs/remotes/origin/topic' },
    ]);
  });

  it('has no accessibility problems', async () => {
    await open();
    await screen.findByText(/feature has 102/);
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});
