import { fireEvent, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { ViewState } from '../../src/shared/protocol';
import { App, type Target, type ViewKind } from '../../webview/src/App';
import { commit, OID } from '../helpers/state';
import { FakeHost, ready, show } from './fakeHost';

const root = '/project';
const problems = async () => (await axe.run(document.body, { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } })).violations;
const PROBLEM = 'Git couldn’t read that.';
const never = () => new Promise<never>(() => {});
const fail = () => {
  throw new Error(PROBLEM);
};
const READS = ['getLog', 'getComparison', 'getBlame', 'getConflict', 'getFileDiff', 'getSetup', 'getActivity', 'searchFiles'] as const;
const reading = (answer: () => never | Promise<never>) => Object.fromEntries(READS.map((method) => [method, answer]));

/** Every view, with what it’s about. A new one without an entry doesn’t compile. */
const VIEWS: { [V in ViewKind]: { target: Target | null; waits: boolean } } = {
  sidebar: { target: null, waits: false },
  graph: { target: null, waits: true },
  setup: { target: null, waits: true },
  lines: { target: { root, path: 'a', side: 'unstaged' }, waits: true },
  blame: { target: { root, path: 'a' }, waits: true },
  conflict: { target: { root, path: 'a' }, waits: true },
  compare: { target: { root, left: 'refs/heads/main', right: 'refs/heads/feature' }, waits: true },
  search: { target: { root, version: OID('a') }, waits: false },
  activity: { target: null, waits: true },
};
const loading = (Object.keys(VIEWS) as ViewKind[]).filter((view) => VIEWS[view].waits);
const announced = (element: HTMLElement) => element.closest('[role="status"], [role="alert"], [aria-live]');

describe('every view', () => {
  it.each(loading)('%s says that it’s loading', async (view) => {
    show(<App view={view} target={VIEWS[view].target} />, new FakeHost({ getState: () => ready({ conflicted: [{ path: 'a', kind: 'conflicted', conflict: 'both-changed' }] }), ...reading(never) }));
    const waiting = await waitFor(() => {
      const found = screen.getAllByText(/(Loading|Comparing|Counting)[^.]*…/);
      expect(found).toHaveLength(1);
      return found[0]!;
    });
    expect(announced(waiting)).not.toBeNull();
    expect(await problems()).toEqual([]);
  });

  it.each(loading)('%s says once what went wrong', async (view) => {
    show(<App view={view} target={VIEWS[view].target} />, new FakeHost({ getState: () => ready({ conflicted: [{ path: 'a', kind: 'conflicted', conflict: 'both-changed' }] }), ...reading(fail) }));
    const message = await screen.findByText(PROBLEM);
    expect(announced(message)).not.toBeNull();
    expect(screen.getAllByText(PROBLEM)).toHaveLength(1);
    expect(await problems()).toEqual([]);
  });

  it.each(Object.keys(VIEWS) as ViewKind[])('%s can be read before anything was asked of it', async (view) => {
    show(<App view={view} target={VIEWS[view].target} />, new FakeHost({ getState: () => ready({ conflicted: [{ path: 'a', kind: 'conflicted', conflict: 'both-changed' }] }), ...reading(never) }));
    await screen.findAllByRole(view === 'lines' || view === 'blame' || view === 'conflict' || view === 'compare' || view === 'graph' ? 'status' : 'heading');
    expect(await problems()).toEqual([]);
  });
});

describe('without a repository to show', () => {
  const states: [string, ViewState, RegExp][] = [
    ['looking', { status: 'loading' }, /Looking for a repository/],
    ['no folder', { status: 'none', hasFolder: false }, /Open a folder/],
    ['an untracked folder', { status: 'none', hasFolder: true }, /isn’t tracked by Git/],
    ['a problem', { status: 'error', message: PROBLEM, suggestion: 'Try again.', canCheck: true }, /couldn’t read/],
  ];

  it.each(states)('has no accessibility problems while %s', async (_, state, text) => {
    show(<App view="sidebar" />, new FakeHost({ getState: () => state }));
    await screen.findByText(text);
    expect(await problems()).toEqual([]);
  });
});

describe('the other dialogs', () => {
  it.each([
    ['the list of actions', 'sidebar', 'Find an action'],
    ['the choice of branches', 'graph', /^Branches: all/],
  ] as const)('%s opens with the focus inside, closes, and gives it back', async (_, view, name) => {
    const host = new FakeHost({ getState: () => ready(), getLog: () => ({ commits: [commit()], hasMore: false }), getNotedCommits: () => [] });
    const user = show(<App view={view} />, host);
    const opener = await screen.findByRole('button', { name });
    await user.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(await problems()).toEqual([]);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
