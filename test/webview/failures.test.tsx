import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

describe('when something breaks', () => {
  it('says that the repository can’t be read', async () => {
    const host = new FakeHost({
      getState: () => {
        throw new Error('The connection was lost.');
      },
    });
    show(<App view="sidebar" />, host);
    expect(await screen.findByText('The connection was lost.')).toBeInTheDocument();
  });

  it('shows what went wrong and a way to try again, instead of an empty page', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = ready();
    if (broken.status !== 'ready') throw new Error('Expected a repository');
    const host = new FakeHost({ ...agreeable, getState: () => ({ ...broken, repo: { ...broken.repo, refs: null as never } }) });
    const user = show(<App view="sidebar" />, host);
    const again = await screen.findByRole('button', { name: 'Try again' });
    host.update(broken);
    await user.click(again);
    expect(await screen.findByRole('textbox', { name: /message/i })).toBeInTheDocument();
    quiet.mockRestore();
  });
});
