import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitSummary, Signature } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, remote, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const commits: CommitSummary[] = [
  commit({ oid: OID('a'), parents: [OID('b'), OID('c')], subject: 'Merge search' }),
  commit({ oid: OID('c'), parents: [OID('b')], subject: 'Add search', author: 'Grace' }),
  commit({ oid: OID('b'), parents: [], subject: '' }),
];
const refs = [local('main'), tag('v1'), local('search', { oid: OID('c') }), remote('origin/search', { oid: OID('c') })];

async function open(options: { list?: CommitSummary[]; hasMore?: boolean; mode?: 'beginner' | 'expert'; state?: object; handlers?: object } = {}) {
  const { list = commits, hasMore = false, mode = 'beginner', state = {}, handlers = {} } = options;
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs, ...state }, mode),
    getLog: ({ limit }) => ({ commits: list.slice(0, limit), hasMore: hasMore || list.length > limit }),
    getCommit: ({ oid }) => ({
      ...list.find((c) => c.oid === oid)!,
      body: 'Why it matters.',
      files: [{ path: 'src/new.ts', origPath: 'src/old.ts', kind: 'renamed' }],
      published: false,
      signature: null,
      inHead: true,
    }),
    ...handlers,
  });
  const user = show(<App view="graph" />, host);
  await waitFor(() => expect(screen.queryByText(/Looking|Loading/)).not.toBeInTheDocument());
  return { host, user };
}

const history = () => within(screen.getByRole('listbox'));
const selected = () => history().queryByRole('option', { selected: true });

describe('the graph', () => {
  it('lists commits with their branches and tags', async () => {
    await open();
    const rows = history().getAllByRole('option');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Current branch: mainv1Merge search');
    expect(rows[1]).toHaveTextContent('origin/search');
    expect(rows[2]).toHaveTextContent('(no message)');
  });

  it('shows where you are without a branch', async () => {
    await open({ state: { head: { ...repoState().head, branch: null } } });
    expect(screen.getByText('You are here')).toBeInTheDocument();
  });

  it('explains an empty history, and errors', async () => {
    await open({ list: [] });
    expect(screen.getByText(/No commits yet/)).toBeInTheDocument();
  });

  it('shows why history can’t be read', async () => {
    await open({
      handlers: {
        getLog: () => {
          throw new Error('Bad object.');
        },
      },
    });
    expect(screen.getByText('Bad object.')).toBeInTheDocument();
  });

  it('moves with the keyboard and stops at the ends', async () => {
    const { user } = await open();
    screen.getByRole('listbox').focus();
    const steps: [string, string][] = [
      ['{ArrowUp}', 'Merge search'],
      ['{ArrowDown}', 'Add search'],
      ['{End}', '(no message)'],
      ['{ArrowDown}', '(no message)'],
      ['{Home}', 'Merge search'],
      ['{PageDown}', '(no message)'],
      ['{PageUp}', 'Merge search'],
    ];
    for (const [key, subject] of steps) {
      await user.keyboard(key);
      expect(selected()).toHaveTextContent(subject);
    }
    expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', selected()!.id);
  });

  it('finds commits by message, author or ID, and jumps between them', async () => {
    const { user } = await open();
    const search = screen.getByLabelText('Find commits');
    await user.type(search, 'search');
    expect(screen.getByText(/2 matches/)).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(selected()).toHaveTextContent('Merge search');
    await user.keyboard('{Enter}');
    expect(selected()).toHaveTextContent('Add search');
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(selected()).toHaveTextContent('Merge search');
    await user.clear(search);
    await user.type(search, 'grace');
    expect(screen.getByText(/1 match/)).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'nothing like this{Enter}');
    expect(screen.getByText('0 matches')).toBeInTheDocument();
  });

  it('draws only the rows in view, and loads more near the end', async () => {
    const list = Array.from({ length: 700 }, (_, i) =>
      commit({ oid: i.toString(16).padStart(40, '0'), parents: [(i + 1).toString(16).padStart(40, '0')], subject: `Commit ${i}` }),
    );
    const { host } = await open({ list });
    expect(history().getAllByRole('option').length).toBeLessThan(60);
    const listbox = screen.getByRole('listbox');
    fireEvent.scroll(listbox, { target: { scrollTop: 290 * 30 } });
    await waitFor(() => expect(host.sent('getLog').map(({ limit }) => limit)).toEqual([300, 600]));
    expect(await screen.findByText('Commit 290')).toBeInTheDocument();
  });

  it('loads again when a branch moves, but not when a file changes', async () => {
    const { host } = await open();
    host.update(ready({ refs, unstaged: [{ path: 'a', kind: 'modified' }] }));
    expect(host.sent('getLog')).toHaveLength(1);
    host.update(ready({ refs: [local('main', { oid: OID('b') })] }));
    await waitFor(() => expect(host.sent('getLog')).toHaveLength(2));
  });
});

describe('commit details', () => {
  const openCommit = async (subject: string, options = {}) => {
    const result = await open(options);
    await result.user.click(screen.getByText(subject));
    await screen.findByText('Why it matters.');
    return { ...result, panel: within(screen.getByRole('complementary')) };
  };

  it('show the message and files, and open comparisons', async () => {
    const { host, user, panel } = await openCommit('Add search');
    expect(panel.getByText('1 file changed')).toBeInTheDocument();
    await user.click(panel.getByRole('button', { name: /^Renamed.*new\.ts/ }));
    expect(host.sent('openDiff')).toEqual([{ path: 'src/new.ts', origPath: 'src/old.ts', commit: OID('c') }]);
    await user.click(panel.getByRole('button', { name: 'Close details' }));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('offer what fits the commit and the mode', async () => {
    const { panel, user } = await openCommit('Merge search');
    expect(panel.getByRole('button', { name: 'Take back commit' })).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Go to commit' })).not.toBeInTheDocument();
    await user.click(screen.getByText('Add search'));
    expect(await screen.findByRole('button', { name: 'Revert commit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take back commit' })).not.toBeInTheDocument();
  });

  it('start actions on this commit and its branches', async () => {
    const { host, user, panel } = await openCommit('Add search', { mode: 'expert' });
    await user.click(panel.getByRole('button', { name: 'Go to commit' }));
    await user.click(panel.getByRole('button', { name: 'Revert commit' }));
    await user.click(panel.getByRole('button', { name: 'Switch to search' }));
    await user.click(panel.getByRole('button', { name: 'Switch to origin/search' }));
    expect(host.executed()).toEqual([
      { type: 'checkoutCommit', commit: OID('c') },
      { type: 'revert', commit: OID('c') },
      { type: 'switchBranch', branch: 'search' },
      { type: 'trackBranch', remoteBranch: 'origin/search' },
    ]);
    await user.click(panel.getByRole('button', { name: 'New branch here' }));
    expect(await screen.findByLabelText('Start from')).toHaveDisplayValue('ccccccc');
  });

  it('show an error when the commit can’t be read', async () => {
    const { user } = await open({
      handlers: {
        getCommit: () => {
          throw new Error('Commit is gone.');
        },
      },
    });
    await user.click(screen.getByText('Add search'));
    expect(await screen.findByText('Commit is gone.')).toBeInTheDocument();
  });

  it('have no accessibility problems', async () => {
    await openCommit('Add search', { mode: 'expert' });
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe('signatures', () => {
  it.each<[Signature | null, string | null]>([
    [{ status: 'good', signer: 'Ada' }, 'Signed by Ada.'],
    [{ status: 'expired', signer: null }, 'Signed, with a key that expired or was withdrawn.'],
    [{ status: 'unchecked', signer: null }, 'Signed. This computer can’t check the signature.'],
    [{ status: 'bad', signer: 'Ada' }, 'The signature doesn’t match. Someone may have changed this commit.'],
    [null, null],
  ])('are explained: %j', async (signature, text) => {
    const { user } = await open({
      handlers: { getCommit: () => ({ ...commits[0]!, body: '', files: [], published: false, inHead: true, signature }) },
    });
    await user.click(history().getAllByRole('option')[0]!);
    const panel = within(await screen.findByRole('complementary', { name: 'Commit details' }));
    await panel.findByText('0 files changed');
    if (text) expect(panel.getByText(text)).toBeVisible();
    else expect(panel.queryByText(/[Ss]igned|signature/)).toBeNull();
  });
});
