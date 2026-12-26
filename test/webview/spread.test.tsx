import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

describe('spreading staged changes', () => {
  it('starts from the staged files', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ staged: [{ path: 'a.txt', kind: 'modified' }] }) });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Spread over older commits' }));
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'spreadChanges', pushed: false } }));
    await user.click(dialog.getByLabelText('Also change commits that are on a remote'));
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'spreadChanges', pushed: true } }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'spreadChanges', pushed: true }]));
  });

  it('isn’t there without staged files', async () => {
    show(<App view="sidebar" />, new FakeHost({ ...agreeable, getState: () => ready({ unstaged: [{ path: 'a.txt', kind: 'modified' }] }) }));
    await screen.findByText('a.txt');
    expect(screen.queryByRole('button', { name: 'Spread over older commits' })).toBeNull();
  });
});
