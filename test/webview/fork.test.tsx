import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../webview/src/App';
import { local, remote } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const refs = [local('main', { isHead: true }), local('next'), remote('upstream/main')];

describe('a fork in the sidebar', () => {
  const open = async (remotes: string[]) => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ remotes, refs }) });
    const user = show(<App view="sidebar" />, host);
    await screen.findByRole('button', { name: 'Get a pull request' });
    return { host, user };
  };

  it('can be updated', async () => {
    const { host, user } = await open(['origin', 'upstream', 'friend']);
    await user.click(screen.getByRole('button', { name: 'Update your fork' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Update a fork|Do it/ }));
    await user.selectOptions(dialog.getByLabelText('Original project'), 'friend');
    await user.selectOptions(dialog.getByLabelText('Branch to update'), 'next');
    await user.click(dialog.getByLabelText('Send it to your fork too'));
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'updateFork', from: 'friend', branch: 'next', push: false } }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'updateFork', from: 'friend', branch: 'next', push: false }]));
  });

  it('only asks what isn’t clear', async () => {
    const { user } = await open(['origin', 'upstream']);
    await user.click(screen.getByRole('button', { name: 'Update your fork' }));
    expect(within(await screen.findByRole('dialog')).queryByLabelText('Original project')).toBeNull();
  });

  it('needs two remotes', async () => {
    await open(['origin']);
    expect(screen.queryByRole('button', { name: 'Update your fork' })).toBeNull();
  });
});
