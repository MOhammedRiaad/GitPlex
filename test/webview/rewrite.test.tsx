import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Comparison, RepoState, Rewrite, RewritePair } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, remote, repoState } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const problems = async () => (await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id);
const [old, now] = [commit({ oid: OID('a'), subject: 'Old title' }), commit({ oid: OID('b'), subject: 'New title' })];
const pair = (more: Partial<RewritePair>): RewritePair => ({ kind: 'same', before: old, after: now, parts: [], ...more });
const rewrite = (more: Partial<Rewrite> = {}): Rewrite => ({ pairs: [], tooMany: null, merges: false, main: null, ...more });
const comparison = (more: Partial<Comparison> = {}): Comparison => ({
  left: old,
  right: now,
  related: true,
  from: OID('c'),
  onlyLeft: { items: [old], total: 1 },
  onlyRight: { items: [now], total: 1 },
  files: [],
  ...more,
});

describe('commits side by side', () => {
  const open = async (answer: Rewrite | Error, { commits = true, compared = comparison() } = {}) => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready(),
      getComparison: () => compared,
      getRewrite: () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const user = show(<App view="compare" target={{ root: repoState().root, left: 'refs/heads/main', right: OID('b'), ...(commits ? { commits } : {}) }} />, host);
    await screen.findByRole('region', { name: 'Files' });
    return { host, user };
  };

  it('say what became of each commit, and show the details of one', async () => {
    const { host, user } = await open(
      rewrite({
        main: { name: 'main', commits: 2 },
        merges: true,
        pairs: [
          pair({
            kind: 'changed',
            parts: [
              { path: null, binary: false, more: 0, lines: [{ side: 'before', text: 'Old title' }, { side: 'after', text: 'New title' }] },
              { path: 'src/a.ts', binary: false, more: 3, lines: [{ side: 'after', text: '+more' }, { side: 'after', text: '-less' }] },
              { path: 'logo.png', binary: true, more: 0, lines: [] },
            ],
          }),
          pair({ kind: 'added', before: null, after: commit({ oid: OID('d'), subject: 'Fresh' }) }),
          pair({ kind: 'gone', before: commit({ oid: OID('e'), subject: '' }), after: null }),
          pair({ kind: 'around', before: commit({ oid: OID('1') }), after: commit({ oid: OID('2') }) }),
          pair({ before: commit({ oid: OID('3') }), after: commit({ oid: OID('4') }) }),
        ],
      }),
    );
    const list = within(await screen.findByRole('list', { name: 'Commits side by side' }));
    expect(screen.getByText('Of the commits, 1 changed, 1 new, 1 gone and 2 the same.')).toBeInTheDocument();
    expect(screen.getByText(/also has 2 commits from a newer main, which aren’t listed here/)).toBeInTheDocument();
    expect(screen.getByText(/Merges can’t be compared like this/)).toBeInTheDocument();
    expect(host.sent('getRewrite')).toEqual([{ left: 'refs/heads/main', right: OID('b') }]);
    await user.click(list.getByText('New title'));
    expect(list.getByText('It was called “Old title”.')).toBeInTheDocument();
    expect(list.getByRole('region', { name: 'Message and author, only in the old one' })).toHaveTextContent('Old title');
    const lines = list.getByRole('region', { name: 'src/a.ts, only in the new one' });
    expect(lines).toHaveTextContent('+more-less');
    expect(lines).toHaveAttribute('tabindex', '0');
    expect(list.getByText('and 3 more lines')).toBeInTheDocument();
    expect(within(list.getByRole('region', { name: 'logo.png' })).getByText(/The file has other content now/)).toBeInTheDocument();
    await user.click(list.getByText('Fresh'));
    await user.click(list.getByText('(no message)'));
    expect(await problems()).toEqual([]);
    await user.click(list.getByRole('button', { name: /Show the old one/ }));
    await user.click(list.getAllByRole('button', { name: /Show it in the graph/ })[1]!);
    expect(host.sent('openGraph')).toEqual([{ target: { commit: OID('a') } }, { target: { commit: OID('e') } }]);
  });

  it('are only read when someone opens them', async () => {
    const { host, user } = await open(rewrite({ pairs: [pair({})] }), { commits: false });
    expect(host.sent('getRewrite')).toEqual([]);
    await user.click(screen.getByText('Commits side by side'));
    expect(await screen.findByText('Every commit still does the same.')).toBeInTheDocument();
  });

  it('say why there’s nothing to see', async () => {
    const { user } = await open(rewrite({ tooMany: 900 }));
    expect(await screen.findByText(/has 900 commits that the other doesn’t, which is too many/)).toBeInTheDocument();
    expect(user).toBeDefined();
  });

  it('report what went wrong, and can have nothing to compare', async () => {
    await open(new Error('These commits are too large.'));
    expect(await screen.findByText('These commits are too large.')).toBeInTheDocument();
    document.body.innerHTML = '';
    await open(rewrite({ main: { name: 'main', commits: 1 } }));
    expect(await screen.findByText('Neither has a commit of its own to compare.')).toBeInTheDocument();
    expect(screen.getByText(/also has 1 commit from a newer main, which isn’t listed here/)).toBeInTheDocument();
  });

  it('need commits on both sides', async () => {
    await open(rewrite(), { compared: comparison({ onlyLeft: { items: [], total: 0 } }) });
    expect(screen.queryByText('Commits side by side')).toBeNull();
  });
});

describe('ways to get there', () => {
  const refs = [local('main'), remote('origin/main', { oid: OID('b') })];
  const sidebar = async (head: Partial<RepoState['head']>, handlers = {}) => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ head: { ...repoState().head, ahead: 1, behind: 1, ...head }, refs }), ...handlers });
    const user = show(<App view="sidebar" />, host);
    await screen.findByRole('button', { name: /Fetch/ });
    return { host, user };
  };
  const [mine, theirs] = ['refs/heads/main', 'refs/remotes/origin/main'];

  it('put the older version first, whoever changed the history', async () => {
    const { host, user } = await sidebar({ dropped: 1 });
    await user.click(screen.getByRole('button', { name: 'See what changed' }));
    await user.click(screen.getByRole('button', { name: 'Use the remote’s version' }));
    await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Do it now' }));
    host.update(ready({ head: { ...repoState().head, ahead: 1, behind: 1, replaced: 1 }, refs }));
    expect(screen.queryByRole('button', { name: 'Use the remote’s version' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'See what changed' }));
    host.update(ready({ head: { ...repoState().head, ahead: 2, behind: 1, dropped: 1 }, refs }));
    expect(screen.queryByRole('button', { name: 'Use the remote’s version' })).toBeNull();
    host.update(ready({ head: { ...repoState().head, ahead: 1, behind: 1 }, refs }));
    await user.click(screen.getByRole('button', { name: 'See what’s different' }));
    host.update(ready({ head: { ...repoState().head, ahead: 1 }, refs }));
    expect(screen.queryByRole('button', { name: /See what/ })).toBeNull();
    expect(host.sent('openCompare')).toEqual([
      { left: mine, right: theirs, commits: true },
      { left: theirs, right: mine, commits: true },
      { left: mine, right: theirs, commits: false },
    ]);
    expect(host.executed()).toEqual([{ type: 'moveBranch', commit: OID('b'), keep: 'uncommitted' }]);
    expect(await problems()).toEqual([]);
  });

  it('are in the message after an action that replaced commits', async () => {
    const { host, user } = await sidebar({ ahead: 0 }, { execute: () => ({ status: 'done', message: 'Pulled.', undoable: true, rewrote: { from: OID('a'), to: OID('b') } }) });
    await user.click(screen.getByRole('button', { name: /Pull/ }));
    const dialog = screen.queryByRole('dialog');
    if (dialog) await user.click(await within(dialog).findByRole('button', { name: 'Do it now' }));
    await user.click(await screen.findByRole('button', { name: 'See what changed' }));
    await waitFor(() => expect(host.sent('openCompare')).toEqual([{ left: OID('a'), right: OID('b'), commits: true }]));
  });

  it('are in the list of recorded actions', async () => {
    const entry = { id: '1', label: 'Edit commits', time: Date.now(), undone: false, branch: 'main', commit: OID('a'), after: OID('b') };
    const { host, user } = await sidebar({}, { getRecovery: () => ({ entries: [entry], lost: [] }), getRecoveryFiles: () => [] });
    await user.click(screen.getByText('Recover lost work'));
    await user.click(await screen.findByText('Edit commits'));
    await user.click(await screen.findByRole('button', { name: 'Compare before and after' }));
    expect(host.sent('openCompare')).toEqual([{ left: OID('a'), right: OID('b'), commits: true }]);
  });
});
