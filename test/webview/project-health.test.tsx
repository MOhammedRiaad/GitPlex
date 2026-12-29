import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Health, ProjectSetup } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const problems = async () => (await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id);
const health = (more: Partial<Health> = {}): Health => ({ problems: [], more: 0, complete: true, harmless: 0, remotes: [], fixed: [], kept: null, trouble: null, details: '', ...more });
const damaged = health({ problems: ['a.txt, as it was in “First”'], remotes: ['origin'], details: 'missing blob 123' });

type Answer = Health | null | Error | Promise<Health>;

/** The health view of a project that can’t be read. */
async function open({ check = [], repair = [] }: { check?: Answer[]; repair?: Answer[] }) {
  const next = async (answers: Answer[]) => {
    const answer = await answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const host = new FakeHost({
    ...agreeable,
    getState: () => ({ status: 'error', message: 'Some of the data is damaged.', suggestion: 'Under Project setup…', canCheck: true }),
    checkProject: () => next(check),
    repairProject: () => next(repair),
  });
  const user = show(<App view="sidebar" />, host);
  const button = await screen.findByRole('button', { name: 'Check for damage' });
  return { host, user, check: () => user.click(button) };
}

describe('a project that can’t be read', () => {
  it('can be checked and repaired', async () => {
    let finish: (result: Health) => void = () => undefined;
    const view = await open({
      check: [new Promise<Health>((resolve) => (finish = resolve))],
      repair: [health({ fixed: ['Downloaded the history from origin.'], kept: '/work/.git/gitplex-damaged/1' })],
    });
    // The button is right there, so there’s no need to say where to find it.
    expect(screen.queryByText('Under Project setup…')).toBeNull();
    await view.check();
    expect(screen.getByRole('status')).toHaveTextContent('Checking. For a large project, this can take minutes.');
    expect(screen.getByRole('button', { name: 'Check for damage' })).toBeDisabled();
    finish(damaged);
    expect(await screen.findByText('a.txt, as it was in “First”')).toBeInTheDocument();
    expect(await problems()).toEqual([]);
    await view.user.click(screen.getByText('What Git said'));
    expect(screen.getByRole('region', { name: 'What Git said' })).toHaveTextContent('missing blob 123');

    expect(screen.getByRole('checkbox', { name: 'Download the whole history from origin again' })).toBeChecked();
    await view.user.click(screen.getByRole('button', { name: 'Repair' }));
    expect(await screen.findByText('Everything is in order again.')).toBeInTheDocument();
    expect(screen.getByText('Downloaded the history from origin.')).toBeInTheDocument();
    expect(screen.getByText(/The damaged files are in \/work\/\.git\/gitplex-damaged\/1\./)).toBeInTheDocument();
    expect(view.host.sent('repairProject')).toEqual([{ download: true }]);
    expect(screen.queryByRole('button', { name: 'Repair' })).toBeNull();
    expect(await problems()).toEqual([]);
  });

  it('doesn’t download when that’s switched off, and says what’s left', async () => {
    const left = health({ ...damaged, fixed: ['Moved a damaged file out of the way.'], trouble: 'It’s too large.', more: 3, complete: false });
    const view = await open({ check: [damaged], repair: [left] });
    await view.check();
    await view.user.click(await screen.findByRole('checkbox'));
    await view.user.click(screen.getByRole('button', { name: 'Repair' }));
    expect(await screen.findByText('These are still damaged or missing:')).toBeInTheDocument();
    expect(screen.getByText('It’s too large.')).toBeInTheDocument();
    expect(screen.getByText('and 3 more')).toBeInTheDocument();
    expect(screen.getByText(/there may be more/)).toBeInTheDocument();
    expect(screen.getByText(/Somebody else’s copy/)).toBeInTheDocument();
    expect(view.host.sent('repairProject')).toEqual([{ download: false }]);
    // It can be tried again, for example with the download.
    expect(screen.getByText('Try the repair again')).toBeInTheDocument();
  });

  it('never asks for a download without a remote', async () => {
    const view = await open({ check: [health({ ...damaged, remotes: [] })], repair: [null] });
    await view.check();
    expect(await screen.findByText('This project has no remote to get missing parts from.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Repair' }));
    expect(view.host.sent('repairProject')).toEqual([{ download: false }]);
    // Cancelled, so what was known before still counts.
    expect(await screen.findByText('These are damaged or missing:')).toBeInTheDocument();
  });

  it('still says what the repair did when the project can be read again', async () => {
    let finish: (result: Health) => void = () => undefined;
    const view = await open({ check: [damaged], repair: [new Promise<Health>((resolve) => (finish = resolve))] });
    await view.check();
    await view.user.click(await screen.findByRole('button', { name: 'Repair' }));
    // The host tells about the new state first.
    view.host.update(ready());
    finish(health({ fixed: ['Made a new list of staged files.'] }));
    const report = within(await screen.findByRole('region', { name: 'After the repair' }));
    expect(report.getByText('Made a new list of staged files.')).toBeInTheDocument();
    expect(await problems()).toEqual([]);
    await view.user.click(report.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'After the repair' })).toBeNull();
  });

  it('forgets that when something else breaks', async () => {
    const view = await open({ check: [damaged], repair: [health({ fixed: ['Did something.'] })] });
    await view.check();
    await view.user.click(await screen.findByRole('button', { name: 'Repair' }));
    await screen.findByText('Did something.');
    view.host.update(ready());
    view.host.update({ status: 'error', message: 'Damaged again.', canCheck: true });
    expect(screen.getByText('Damaged again.')).toBeInTheDocument();
    expect(screen.queryByText('Did something.')).toBeNull();
  });

  it('forgets that in another project', async () => {
    const view = await open({ check: [damaged], repair: [health({ fixed: ['Did something.'] })] });
    await view.check();
    await view.user.click(await screen.findByRole('button', { name: 'Repair' }));
    await screen.findByText('Did something.');
    view.host.update(ready());
    expect(screen.getByText('Did something.')).toBeInTheDocument();
    view.host.update(ready({ root: '/other' }));
    expect(screen.queryByText('Did something.')).toBeNull();
  });

  it('says where to go in tabs that couldn’t show the outcome', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ({ status: 'error', message: 'Damaged.', suggestion: 'Look under Project setup.', canCheck: true }) });
    show(<App view="graph" />, host);
    expect(await screen.findByText('Look under Project setup.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check for damage' })).toBeNull();
  });

  it('says when nothing’s wrong, and when the check failed', async () => {
    const view = await open({ check: [health({ harmless: 1 }), new Error('Git didn’t start.')] });
    await view.check();
    expect(await screen.findByText('Everything is in order.')).toBeInTheDocument();
    expect(screen.getByText(/1 oddity/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Repair' })).toBeNull();
    await view.check();
    expect(await screen.findByRole('alert')).toHaveTextContent('Git didn’t start.');
  });
});

it('isn’t offered when Git itself is the problem', async () => {
  show(<App view="sidebar" />, new FakeHost({ ...agreeable, getState: () => ({ status: 'error', message: 'Git isn’t installed.', suggestion: 'Install it.' }) }));
  expect(await screen.findByText('Install it.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Check for damage' })).toBeNull();
});

it('is in the sidebar when the current branch lost its place', async () => {
  const state = ready({ damaged: true });
  show(<App view="sidebar" />, new FakeHost({ ...agreeable, getState: () => state }));
  const section = within(await screen.findByRole('region', { name: 'Damaged branch' }));
  expect(section.getByRole('button', { name: 'Check for damage' })).toBeEnabled();
  expect(screen.queryByRole('textbox', { name: 'Commit message' })).toBeNull();
  expect(await problems()).toEqual([]);
});

it('is under Project setup', async () => {
  const gone = { ok: false as const, problem: 'Not here.' };
  const setup: ProjectSetup = { identity: gone, remotes: gone, submodules: gone, folders: gone, largeFiles: gone, hooks: gone, signing: gone, preferences: gone, space: gone };
  const host = new FakeHost({ ...agreeable, getState: () => ready(), getSetup: () => setup, checkProject: () => health() });
  const user = show(<App view="setup" />, host);
  await user.click(await screen.findByRole('button', { name: 'Check for damage' }));
  await waitFor(() => expect(screen.getByText('Everything is in order.')).toBeInTheDocument());
  expect(await problems()).toEqual([]);
});

it('is still there when the setup can’t be read at all', async () => {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready(),
    getSetup: () => {
      throw new Error('Damaged.');
    },
  });
  show(<App view="setup" />, host);
  expect(await screen.findByText('Damaged.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check for damage' })).toBeEnabled();
});
