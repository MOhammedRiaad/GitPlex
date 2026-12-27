import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { App } from '../../webview/src/App';
import { local, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

async function open(remotes: string[]) {
  const host = new FakeHost({ ...agreeable, getState: () => ready({ refs: [local('main'), tag('v1')], remotes }) });
  const user = show(<App view="sidebar" />, host);
  await user.click(await screen.findByText('Tags', { selector: 'summary h2, summary h2 *' }));
  await user.click(screen.getByRole('button', { name: 'Rename v1' }));
  return { host, user, dialog: within(await screen.findByRole('dialog')) };
}

describe('renaming a tag in the sidebar', () => {
  it('asks for the new name, and whether the remote gets it too', async () => {
    const { host, user, dialog } = await open(['origin']);
    const name = dialog.getByLabelText('New name');
    expect(name).toHaveValue('v1');
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
    await user.clear(name);
    await user.type(name, 'v2');
    await user.click(dialog.getByLabelText('Rename it on the remote too'));
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'renameTag', tag: 'v1', to: 'v2', onRemote: true } }));
    await user.click(await dialog.findByRole('button', { name: /^Do it|^Rename|^OK|^Confirm|^Run/ }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'renameTag', tag: 'v1', to: 'v2', onRemote: true }]));
  });

  it('doesn’t offer the remote without one', async () => {
    const { dialog } = await open([]);
    expect(dialog.getByLabelText('New name')).toBeInTheDocument();
    expect(dialog.queryByLabelText('Rename it on the remote too')).not.toBeInTheDocument();
  });
});
