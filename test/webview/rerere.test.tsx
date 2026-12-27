import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { FileChange, ProjectSetup, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const file = (path: string): FileChange => ({ path, kind: 'conflicted', conflict: 'both-changed' });
const sides = { ours: 'your version', theirs: 'other' };

async function sidebar(state: Partial<RepoState>) {
  const host = new FakeHost({ ...agreeable, getState: () => ready({ inProgress: 'merge', sides, ...state }) });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('list', { name: 'Files with conflicts' });
  return { host, user };
}

describe('a conflict that Git filled in from memory', () => {
  it('says so, and offers to look at the result or settle the file again', async () => {
    const { host, user } = await sidebar({ conflicted: [file('dir/a.txt'), file('b.txt')], remembered: ['dir/a.txt'] });
    expect(screen.getByText(/Git settled “dir\/a.txt” from memory/)).toBeInTheDocument();
    expect(screen.getAllByText('Git filled this in from memory.')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /Look at the result: a\.txt/ }));
    expect(host.sent('openDiff')).toEqual([{ path: 'dir/a.txt', side: 'conflicted' }]);
    await user.click(screen.getByRole('button', { name: /Forget and settle again: a\.txt/ }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'forgetSolution', path: 'dir/a.txt' }]));
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });

  it('says how many when there are several', async () => {
    await sidebar({ conflicted: [file('a'), file('b')], remembered: ['a', 'b'] });
    expect(screen.getByText(/Git settled 2 of these files from memory/)).toBeInTheDocument();
  });

  it('isn’t mentioned otherwise', async () => {
    await sidebar({ conflicted: [file('a')] });
    expect(screen.queryByText(/from memory/)).not.toBeInTheDocument();
  });
});

describe('remembered solutions on the setup page', () => {
  const gone = { ok: false as const, problem: 'Not here.' };
  const open = (memory: ProjectSetup['memory']) => {
    const setup: ProjectSetup = {
      identity: gone,
      remotes: gone,
      submodules: gone,
      folders: gone,
      largeFiles: gone,
      hooks: gone,
      signing: gone,
      preferences: { ok: true, value: [{ name: 'rememberConflicts', enabled: true }] },
      memory,
      space: gone,
    };
    const host = new FakeHost({ ...agreeable, getState: () => ready(), getSetup: () => setup });
    return { host, user: show(<App view="setup" />, host) };
  };
  const part = async () => within(await screen.findByRole('region', { name: 'How Git works for you' }));

  it('are counted and can all be forgotten', async () => {
    const { host, user } = open({ ok: true, value: 3 });
    const section = await part();
    expect(section.getByText('Git remembers 3 solutions to conflicts in this project.')).toBeInTheDocument();
    expect(section.getByText('That can’t be undone.')).toBeInTheDocument();
    await user.click(section.getByRole('button', { name: 'Forget them all' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'forgetAllSolutions' }]));
  });

  it('offer nothing when there are none', async () => {
    open({ ok: true, value: 0 });
    const section = await part();
    expect(section.getByText('No solutions to conflicts are remembered in this project.')).toBeInTheDocument();
    expect(section.queryByRole('button', { name: 'Forget them all' })).not.toBeInTheDocument();
  });
});
