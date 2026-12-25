import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ProjectSetup } from '../../src/shared/types';
import { fileSize } from '../../webview/src/lib/format';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const ok = <T,>(value: T) => ({ ok: true as const, value });
const gone = { ok: false as const, problem: 'Not here.' };
const base: ProjectSetup = {
  identity: ok({ name: null, email: null, own: false }),
  remotes: ok([]),
  submodules: gone,
  folders: gone,
  largeFiles: gone,
  hooks: gone,
  signing: gone,
  preferences: ok([{ name: 'rememberConflicts', enabled: false }]),
  space: ok({ history: 0, ignored: ['.env', 'build/'] }),
};
const open = (setup: Partial<ProjectSetup> = {}) => {
  const host = new FakeHost({ ...agreeable, getState: () => ready(), getSetup: () => ({ ...base, ...setup }) });
  return { host, user: show(<App view="setup" />, host) };
};
const part = async (name: string) => within(await screen.findByRole('region', { name }));

describe('name and email', () => {
  it('ask for both the first time', async () => {
    const { host, user } = open();
    const who = await part('Your name and email');
    expect(who.getByText(/doesn’t know who you are yet/)).toBeInTheDocument();
    await user.type(who.getByLabelText('Name'), 'Ada');
    expect(who.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(who.getByLabelText('Email'), 'ada@example.com{Enter}');
    await waitFor(() =>
      expect(host.executed()).toEqual([{ type: 'setIdentity', name: 'Ada', email: 'ada@example.com', everywhere: true }]),
    );
  });

  it('can be only for this project', async () => {
    const { host, user } = open({ identity: ok({ name: 'Ada', email: 'ada@example.com', own: false }) });
    const who = await part('Your name and email');
    expect(who.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(who.getByLabelText('In all my projects'));
    await user.click(who.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(host.executed()).toMatchObject([{ everywhere: false }]));
  });
});

describe('remotes', () => {
  it('start with an address', async () => {
    const { user } = open();
    await user.click((await part('Remotes')).getByRole('button', { name: 'Connect to a remote' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByLabelText('Name')).toHaveValue('origin');
    await waitFor(() => expect(dialog.getByLabelText('Address')).toHaveFocus());
  });

  it('can be changed and forgotten, and show a saved password as a problem', async () => {
    const remote = { name: 'origin', url: 'https://a:•••@example.com', hasPassword: true, pushUrl: 'https://push.example.com' };
    const { host, user } = open({ remotes: ok([remote]) });
    const remotes = await part('Remotes');
    expect(remotes.getByText(/A password is saved/)).toBeInTheDocument();
    expect(remotes.getByText('Pushes go to https://push.example.com')).toBeInTheDocument();
    await user.click(remotes.getByRole('button', { name: 'Disconnect from origin' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'removeRemote', remote: 'origin' }]));
    await user.click(remotes.getByRole('button', { name: 'Change origin' }));
    expect(within(await screen.findByRole('dialog')).getByLabelText('Address')).toHaveValue(remote.url);
  });
});

it('preferences save right away', async () => {
  const { host, user } = open();
  const box = (await part('How Git works for you')).getByLabelText('Remember how I resolve conflicts');
  expect(box).toHaveAccessibleDescription(/same answer/);
  await user.click(box);
  await waitFor(() => expect(host.executed()).toEqual([{ type: 'setPreference', name: 'rememberConflicts', enabled: true }]));
});

describe('disk space', () => {
  it('deletes nothing that wasn’t chosen', async () => {
    const { host, user } = open();
    const space = await part('Disk space');
    expect(space.getByRole('button', { name: 'Delete' })).toBeDisabled();
    await user.click(space.getByLabelText('.env'));
    await user.click(space.getByLabelText('build/'));
    await user.click(space.getByLabelText('.env'));
    await user.click(space.getByRole('button', { name: 'Delete 1 of 2' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'deleteIgnored', paths: ['build/'] }]));
    await user.click(space.getByRole('button', { name: 'Tidy up the history' }));
    await waitFor(() => expect(host.executed()).toHaveLength(2));
  });

  it('says when nothing is ignored', async () => {
    open({ space: ok({ history: 5, ignored: [] }) });
    expect((await part('Disk space')).getByText('There are no ignored files.')).toBeInTheDocument();
  });

  it.each([
    [0, '0 KB'],
    [100, 'less than 1 KB'],
    [2_500_000, '2.4 MB'],
    [50_000_000, '48 MB'],
    [3_000_000_000, '2.8 GB'],
  ])('writes %i bytes as %s', (bytes, text) => expect(fileSize(bytes)).toBe(text));
});
