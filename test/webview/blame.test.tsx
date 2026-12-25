import { screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Blame } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { OID } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const [first, second] = [OID('1'), OID('2')];
const by = { author: 'Ada', email: 'ada@example.com' };
const blame: Blame = {
  status: 'lines',
  commits: {
    [first]: { oid: first, ...by, date: 1_700_000_000, subject: 'Create' },
    [second]: { oid: second, ...by, author: 'Bo', date: 1_710_000_000, subject: 'Improve' },
  },
  blocks: [
    { commit: first, first: 1, lines: ['one', '  two'], original: { path: 'src/old.ts', first: 4 }, previous: null },
    { commit: second, first: 3, lines: ['three'], original: { path: 'src/app.ts', first: 3 }, previous: { path: 'src/old.ts', commit: first } },
    { commit: null, first: 4, lines: ['four'], original: { path: 'src/app.ts', first: 4 }, previous: { path: 'src/app.ts', commit: second } },
  ],
};
const target = { root: '/project', path: 'src/app.ts' };

const open = (answer: Blame = blame) => {
  const host = new FakeHost({ ...agreeable, getState: () => ready(), getBlame: () => answer });
  return { host, user: show(<App view="blame" target={target} />, host) };
};

describe('who changed each line', () => {
  it('shows every line with its commit, without accessibility problems', async () => {
    const { user } = open();
    expect(await screen.findByRole('button', { name: /^Lines 1 to 2: Create/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Not committed yet')).toBeInTheDocument();
    expect(screen.getByText('three')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Line 3: Improve/ }));
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });

  it('opens the commit, and the history of just these lines', async () => {
    const { host, user } = open();
    await user.click(await screen.findByRole('button', { name: /^Lines 1 to 2: Create/ }));
    await user.click(screen.getByRole('button', { name: 'Show in the graph' }));
    await user.click(screen.getByRole('button', { name: 'History of 2 lines' }));
    expect(host.sent('openGraph')).toEqual([
      { target: { commit: first } },
      // The numbers belong to the file as it was in that commit.
      { target: { lines: { path: 'src/old.ts', commit: first, from: 4, to: 5 } } },
    ]);
    expect(screen.getByText('The file started with this commit.')).toBeInTheDocument();
  });

  it('goes back to before a change, and returns', async () => {
    const { host, user } = open();
    await user.click(await screen.findByRole('button', { name: /^Line 3: Improve/ }));
    await user.click(screen.getByRole('button', { name: 'File before this change' }));
    expect(await screen.findByText(/Before “Improve”, at 1111111/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /old\.ts/ })).toBeInTheDocument();
    await waitFor(() => expect(host.sent('getBlame').at(-1)).toEqual({ path: 'src/old.ts', commit: first }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(host.sent('getBlame').at(-1)).toEqual({ path: 'src/app.ts', commit: null }));
  });

  it('has no commit to show for lines that aren’t committed', async () => {
    const { user } = open();
    const line = await screen.findByRole('button', { name: /^Line 4: Not committed/ });
    await user.click(line);
    expect(screen.getByText('Line 4 isn’t committed yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show in the graph' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'File before this change' }));
    expect(await screen.findByText(/Before “your changes”/)).toBeInTheDocument();
  });

  it('only loads an old version once, but the file on disk after every change', async () => {
    const { host } = open();
    await screen.findByText('three');
    host.update(ready({ unstaged: [{ path: 'src/app.ts', kind: 'modified' }] }));
    await waitFor(() => expect(host.sent('getBlame')).toHaveLength(2));
  });

  it('explains when it can’t', async () => {
    open({ status: 'unsupported', reason: 'This isn’t a text file.' });
    expect(await screen.findByText('This isn’t a text file.')).toBeInTheDocument();
  });

  it('stops when another repository is chosen', async () => {
    const { host } = open();
    await screen.findByText('three');
    host.update(ready({ root: '/other' }));
    expect(screen.getByText(/in another repository/)).toBeInTheDocument();
  });
});
