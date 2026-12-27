import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Mode, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

async function sidebar(mode: Mode, state: Partial<RepoState> = {}) {
  const host = new FakeHost({ ...agreeable, getState: () => ready(state, mode) });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('region', { name: 'Commit' });
  return { host, user };
}
const button = () => screen.queryByRole('button', { name: 'Commit without changes' });

describe('commit without changes', () => {
  it('is offered to experts, needs a message and is sent as such', async () => {
    const { host, user } = await sidebar('expert', { unstaged: [{ path: 'a', kind: 'modified' }] });
    expect(button()).toBeDisabled();
    await user.type(screen.getByLabelText('Commit message'), 'Build again');
    await user.click(button()!);
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'commit', message: 'Build again', amend: false, all: false, empty: true }]));
  });

  it.each([
    ['beginners', 'beginner', {}],
    ['staged changes', 'expert', { staged: [{ path: 'a', kind: 'modified' }] }],
    ['a merge under way', 'expert', { inProgress: 'merge' }],
  ] as const)('isn’t offered with %s', async (_, mode, state) => {
    await sidebar(mode, state as Partial<RepoState>);
    expect(button()).not.toBeInTheDocument();
  });
});
