import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { ProjectSetup, Speed } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, ready, show } from './fakeHost';

async function open(speed: Speed[]) {
  const gone = { ok: false as const, problem: 'Not here.' };
  const setup: ProjectSetup = {
    identity: gone,
    remotes: gone,
    submodules: gone,
    folders: gone,
    largeFiles: gone,
    hooks: gone,
    signing: gone,
    preferences: gone,
    speed: { ok: true, value: speed },
    space: gone,
  };
  const host = new FakeHost({ ...agreeable, getState: () => ready(), getSetup: () => setup });
  const user = show(<App view="setup" />, host);
  const part = within(await screen.findByRole('region', { name: 'Faster in large projects' }));
  return { host, user, part };
}

describe('settings for large projects on the setup page', () => {
  it('have one switch each', async () => {
    const { host, user, part } = await open([
      { name: 'fileWatcher', enabled: true },
      { name: 'untrackedCache', enabled: false },
      { name: 'commitGraph', enabled: false },
    ]);
    expect(part.getByLabelText('Watch for changed files')).toBeChecked();
    await user.click(part.getByLabelText('Remember folders without new files'));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'setPreference', name: 'untrackedCache', enabled: true }]));
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });

  it('explain the ones that can’t be changed', async () => {
    const { part } = await open([{ name: 'fileWatcher', enabled: false, unavailable: 'This needs Git 2.37 or newer.' }]);
    expect(part.getByLabelText('Watch for changed files')).toBeDisabled();
    expect(part.getByLabelText('Watch for changed files')).toHaveAccessibleDescription('This needs Git 2.37 or newer.');
  });
});
