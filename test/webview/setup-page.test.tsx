import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { ProjectSetup, RepoState, SigningKey } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const ok = <T,>(value: T) => ({ ok: true as const, value });
const ssh: SigningKey = { format: 'ssh', key: '/home/ada/.ssh/id.pub', label: 'id (ada@example.com)' };
const gpg: SigningKey = { format: 'openpgp', key: 'A'.repeat(40), label: 'Ada <ada@example.com>' };

const empty: ProjectSetup = {
  identity: ok({ name: 'Ada', email: 'ada@example.com', own: false }),
  remotes: ok([]),
  preferences: ok([]),
  space: ok({ history: 2_500_000, ignored: [] }),
  submodules: ok([]),
  folders: ok({ active: false, ownPatterns: false, chosen: [], available: [] }),
  largeFiles: ok({ version: '3.8.1', patterns: [], files: 0, placeholders: 0, uploads: 'missing' }),
  hooks: ok({ folder: '/project/.git/hooks', shared: false, items: [] }),
  signing: ok({ enabled: false, key: null, keys: [], ssh: true }),
};
const full: ProjectSetup = {
  identity: ok({ name: null, email: null, own: false }),
  remotes: ok([
    { name: 'origin', url: 'https://ada:•••@example.com/a.git', hasPassword: true, pushUrl: 'https://example.com/push.git' },
    { name: 'upstream', url: 'https://example.com/b.git', hasPassword: false, pushUrl: null },
  ]),
  preferences: ok([
    { name: 'rememberConflicts', enabled: true },
    { name: 'pruneBranches', enabled: false },
  ]),
  space: ok({ history: 2_500_000, ignored: ['.env', 'build/', 'node_modules/'] }),
  submodules: ok([
    { path: 'libs/a', url: 'https://example.com/a.git', status: 'missing', branch: null, changes: 0 },
    { path: 'libs/b', url: 'https://example.com/b.git', status: 'different', branch: 'main', changes: 2 },
    { path: 'libs/c', url: 'https://example.com/c.git', status: 'recorded', branch: null, changes: 0 },
    { path: 'libs/d', url: 'https://example.com/d.git', status: 'missing', branch: null, changes: 0 },
  ]),
  folders: ok({ active: false, ownPatterns: false, chosen: [], available: ['app', 'app/api', 'app/web', 'docs'] }),
  largeFiles: ok({ version: '3.8.1', patterns: ['*.psd'], files: 3, placeholders: 2, uploads: 'missing' }),
  hooks: ok({
    folder: '/project/.git/hooks',
    shared: false,
    items: [
      { name: 'pre-commit', enabled: false, lfs: false },
      { name: 'pre-push', enabled: true, lfs: true },
      { name: 'reference-transaction', enabled: true, lfs: false },
    ],
  }),
  signing: ok({ enabled: false, key: null, keys: [ssh, gpg], ssh: true }),
};

async function open(setup: Partial<ProjectSetup> = {}, handlers: ConstructorParameters<typeof FakeHost>[0] = {}) {
  const host = new FakeHost({ ...agreeable, getState: () => ready(), getSetup: () => ({ ...full, ...setup }), ...handlers });
  const user = show(<App view="setup" />, host);
  await screen.findByRole('region', { name: 'Checks' });
  return { host, user };
}
const part = (name: string) => within(screen.getByRole('region', { name }));

describe('the setup page', () => {
  it('has no accessibility problems, full or empty', async () => {
    await open();
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });

  it('says what each part is for when there’s nothing yet', async () => {
    await open(empty);
    expect((await axe.run(document.body)).violations).toEqual([]);
    expect(part('Repositories inside this one').getByText(/There are none/)).toBeVisible();
    expect(part('Folders on your disk').getByText(/no folders in this project/)).toBeVisible();
    expect(part('Large files').getByText(/All files are in the normal history/)).toBeVisible();
    expect(part('Checks').getByText(/Nothing runs by itself/)).toBeVisible();
    expect(part('Signed commits').getByText('ssh-keygen -t ed25519')).toBeVisible();
    expect(part('Signed commits').queryByRole('button')).toBeNull();
  });

  it('reads everything again after the project changed', async () => {
    const { host } = await open();
    host.update(ready({ undo: { id: '1', label: 'x', time: 0 } }));
    await waitFor(() => expect(host.sent('getSetup')).toHaveLength(2));
  });

  it('shows what went wrong in one part, or in all', async () => {
    await open({ hooks: { ok: false, problem: 'No access.' } });
    expect(part('Checks').getByText(/couldn’t be read. No access/)).toBeVisible();
    expect(part('Large files').getByText('*.psd')).toBeVisible();
    const host = new FakeHost({ getState: () => ready(), getSetup: () => Promise.reject(new Error('Git is gone.')) });
    show(<App view="setup" />, host);
    expect(await screen.findByText('Git is gone.')).toBeVisible();
  });
});

describe('submodules', () => {
  it('offer what makes sense for each one', async () => {
    const { host, user } = await open();
    const list = part('Repositories inside this one');
    expect(list.getByText(/at another version.*on main, with 2 uncommitted changes/)).toBeVisible();
    await user.click(list.getByRole('button', { name: 'Download libs/a' }));
    await user.click(list.getByRole('button', { name: 'Go to the project’s version of libs/b' }));
    await user.click(list.getByRole('button', { name: 'Get the newest version of libs/c' }));
    await user.click(list.getByRole('button', { name: 'Remove libs/c' }));
    await user.click(list.getByRole('button', { name: 'Download all 2' }));
    expect(host.executed()).toEqual([
      { type: 'updateSubmodules', paths: ['libs/a'], latest: false },
      { type: 'updateSubmodules', paths: ['libs/b'], latest: false },
      { type: 'updateSubmodules', paths: ['libs/c'], latest: true },
      { type: 'removeSubmodule', path: 'libs/c' },
      { type: 'updateSubmodules', paths: ['libs/a', 'libs/d'], latest: false },
    ]);
    expect(list.queryByRole('button', { name: 'Open libs/a in a new window' })).toBeNull();
    await user.click(list.getByRole('button', { name: 'Open libs/b in a new window' }));
    expect(host.sent('openSubmodule')).toEqual([{ path: 'libs/b' }]);
  });

  it('can be added with an address', async () => {
    const { host, user } = await open(empty, { plan: () => ({ ok: true, plan: plan({ title: 'Add it' }), needsConfirm: true }) });
    await user.click(screen.getByRole('button', { name: 'Add a repository' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Address of the repository' }), 'https://x.org/a');
    await user.type(dialog.getByRole('textbox', { name: 'Folder (optional)' }), 'libs/a');
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'addSubmodule', url: 'https://x.org/a', folder: 'libs/a' } }));
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'addSubmodule', url: 'https://x.org/a', folder: 'libs/a' }]);
  });
});

describe('folders', () => {
  const box = (name: string) => part('Folders on your disk').getByRole<HTMLInputElement>('checkbox', { name });

  it('get hidden by leaving out what you don’t need', async () => {
    const { host, user } = await open();
    const button = screen.getByRole('button', { name: 'Show only the chosen folders' });
    expect(button).toBeDisabled();
    expect(box('app')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Show folders in app' }));
    await user.click(box('api'));
    expect(box('app')).not.toBeChecked();
    expect(box('app').indeterminate).toBe(true);
    await user.click(box('docs'));
    await user.click(button);
    expect(host.executed()).toEqual([{ type: 'showFolders', folders: ['app/web'] }]);
    await user.click(box('web'));
    expect(button).toBeDisabled();
  });

  it('come back all at once, or by choosing all of them', async () => {
    const folders = ok({ active: true, ownPatterns: false, chosen: ['app/web'], available: ['app', 'app/api', 'app/web', 'docs'] });
    const { host, user } = await open({ folders });
    // Starts open, because only a part of it is chosen.
    expect(box('web')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Show all folders' }));
    await user.click(box('app'));
    await user.click(box('docs'));
    await user.click(screen.getByRole('button', { name: 'Show all folders' }));
    expect(host.executed()).toEqual([{ type: 'showAllFolders' }, { type: 'showAllFolders' }]);
  });

  it('chosen with patterns can only be shown again', async () => {
    const folders = ok({ active: true, ownPatterns: true, chosen: [], available: ['app'] });
    const { host, user } = await open({ folders });
    expect(part('Folders on your disk').queryByRole('checkbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show all folders' }));
    expect(host.executed()).toEqual([{ type: 'showAllFolders' }]);
  });
});

describe('large files', () => {
  const large = (overrides: object) => ({
    largeFiles: ok({ version: '3.8.1', patterns: ['*.psd'], files: 1, placeholders: 0, uploads: 'ready' as const, ...overrides }),
  });

  it('can be downloaded, and stop being stored', async () => {
    const { host, user } = await open();
    expect(part('Large files').getByText('2 files are only a placeholder on your disk.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Download 2 files' }));
    await user.click(screen.getByRole('button', { name: 'Stop storing *.psd with Git LFS' }));
    expect(host.executed()).toEqual([{ type: 'downloadLargeFiles' }, { type: 'untrackLargeFiles', pattern: '*.psd' }]);
  });

  it('say what’s missing', async () => {
    await open(large({ uploads: 'missing' }));
    expect(screen.getByRole('button', { name: 'Set up Git LFS' })).toBeEnabled();
    expect(screen.getByText('1 committed file is stored this way.')).toBeVisible();
  });

  it('need Git LFS', async () => {
    await open(large({ version: null }));
    expect(part('Large files').getByText(/stores some files with Git LFS \(\*\.psd\)/)).toBeVisible();
    expect(part('Large files').getByRole('link', { name: 'git-lfs.com' })).toHaveAttribute('href', 'https://git-lfs.com');
    expect(part('Large files').queryByRole('button')).toBeNull();
  });

  it('explain when another check is in the way', async () => {
    await open(large({ uploads: 'blocked', placeholders: 1 }));
    expect(part('Large files').getByText(/git lfs pre-push/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Store files with Git LFS' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Download 1/ })).toBeNull();
  });

  it('are chosen by a pattern', async () => {
    const { host, user } = await open();
    await user.click(screen.getByRole('button', { name: 'Store files with Git LFS' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Which files' }), '*.mp4');
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'trackLargeFiles', pattern: '*.mp4' } }));
  });
});

describe('checks', () => {
  it('turn on and off, except the one Git LFS needs', async () => {
    const { host, user } = await open();
    const checks = part('Checks');
    await user.click(checks.getByRole('checkbox', { name: 'Before each commit pre-commit' }));
    await user.click(checks.getByRole('checkbox', { name: /reference-transaction/ }));
    expect(checks.queryByRole('checkbox', { name: /Before each push/ })).toBeNull();
    expect(checks.getByText(/Git LFS also has its own/)).toBeVisible();
    expect(host.executed()).toEqual([
      { type: 'toggleHook', name: 'pre-commit', enabled: true },
      { type: 'toggleHook', name: 'reference-transaction', enabled: false },
    ]);
    await user.click(checks.getByRole('button', { name: 'Open the file of pre-commit' }));
    expect(host.sent('openHook')).toEqual([{ name: 'pre-commit' }]);
  });

  it('can turn on one that Git LFS needs', async () => {
    const { host, user } = await open({
      hooks: ok({ folder: '/x', shared: false, items: [{ name: 'pre-push', enabled: false, lfs: true }, { name: 'post-merge', enabled: true, lfs: true }] }),
    });
    await user.click(part('Checks').getByRole('checkbox', { name: 'Before each push pre-push, needed by Git LFS' }));
    expect(host.executed()).toEqual([{ type: 'toggleHook', name: 'pre-push', enabled: true }]);
  });

  it('say when only Git LFS has some', async () => {
    await open({ hooks: ok({ folder: '/x', shared: false, items: [{ name: 'post-merge', enabled: true, lfs: true }] }) });
    expect(part('Checks').getByText(/no checks of your own/)).toBeVisible();
  });

  it('show the file before it’s created', async () => {
    const { host, user } = await open(empty, {
      plan: () => ({ ok: true, plan: plan({ steps: [], content: '#!/bin/sh\nnpm test\n' }), needsConfirm: true }),
    });
    await user.click(screen.getByRole('button', { name: 'Add a check' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Command' }), 'npm test');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'When to run it' }), 'Before each push');
    expect(await dialog.findByRole('region', { name: 'What the file will contain' })).toHaveTextContent('npm test');
    expect(dialog.queryByRole('heading', { name: /Git command/ })).toBeNull();
    await user.click(await dialog.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'addHook', name: 'pre-push', command: 'npm test' }]);
  });

  it('that the project shares can only be read', async () => {
    await open({ hooks: ok({ folder: '/project/.husky', shared: true, items: [{ name: 'pre-commit', enabled: true, lfs: false }] }) });
    expect(part('Checks').getByRole('checkbox')).toBeDisabled();
    expect(part('Checks').getByText(/“\/project\/.husky”/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a check' })).toBeNull();
  });
});

describe('signing', () => {
  it('starts with a chosen key', async () => {
    const { host, user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Key' }), gpg.key);
    await user.click(part('Signed commits').getByRole('checkbox', { name: 'In all my projects' }));
    await user.click(screen.getByRole('button', { name: 'Sign my commits' }));
    expect(host.executed()).toEqual([{ type: 'startSigning', format: 'openpgp', key: gpg.key, everywhere: true }]);
  });

  it('shows the key in use, and stops', async () => {
    const { host, user } = await open({ signing: ok({ enabled: true, key: gpg.key, keys: [ssh, gpg], ssh: true }) });
    expect(screen.getByText(`Your commits get signed with ${gpg.label}.`)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Key' })).toHaveValue(gpg.key);
    await user.click(screen.getByRole('button', { name: 'Stop signing' }));
    expect(host.executed()).toEqual([{ type: 'stopSigning' }]);
  });

  it('can stop when the key isn’t here', async () => {
    await open({ signing: ok({ enabled: true, key: 'ABC', keys: [], ssh: false }) });
    expect(screen.getByText('Your commits get signed with ABC.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stop signing' })).toBeEnabled();
    expect(screen.queryByText(/ssh-keygen/)).toBeNull();
  });
});

describe('the sidebar', () => {
  async function sidebar(repo: Partial<RepoState>, mode: 'beginner' | 'expert' = 'beginner', handlers = {}) {
    const host = new FakeHost({ ...agreeable, getState: () => ready(repo, mode), ...handlers });
    const user = show(<App view="sidebar" />, host);
    await screen.findByRole('button', { name: 'Project setup' });
    return { host, user };
  }

  it('leads to the setup page, and offers missing repositories', async () => {
    const { host, user } = await sidebar({ sparse: true, missingSubmodules: ['libs/a', 'libs/b'] });
    expect(screen.getByText(/Only some folders/)).toBeVisible();
    expect(screen.getByText(/^2 folders are empty/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Download them' }));
    expect(host.executed()).toEqual([{ type: 'updateSubmodules', paths: ['libs/a', 'libs/b'], latest: false }]);
    await user.click(screen.getByRole('button', { name: 'Project setup' }));
    expect(host.sent('openSetup')).toHaveLength(1);
  });

  it('names a single missing one', async () => {
    await sidebar({ missingSubmodules: ['libs/a'] });
    expect(screen.getByText(/^The folder “libs\/a” is empty/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download it' })).toBeEnabled();
    expect(screen.queryByText(/Only some folders/)).toBeNull();
  });

  it('shows what a check said, and lets experts skip it once', async () => {
    let failing = true;
    const { host, user } = await sidebar({ staged: [{ path: 'a', kind: 'modified' }] }, 'expert', {
      execute: () =>
        failing
          ? { status: 'failed', message: 'A check stopped the commit.', details: 'x', output: '2 tests failed' }
          : { status: 'done', message: 'Done.', undoable: true },
    });
    await user.type(screen.getByRole('textbox', { name: 'Commit message' }), 'Work');
    await user.click(screen.getByRole('button', { name: 'Commit' }));
    expect(await screen.findByRole('region', { name: 'What the check said' })).toHaveTextContent('2 tests failed');
    expect(screen.getByRole('textbox', { name: 'Commit message' })).toHaveValue('Work');
    failing = false;
    await user.click(screen.getByRole('checkbox', { name: 'Skip checks' }));
    expect(screen.getByText('git commit --no-verify --message Work')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Commit' }));
    expect(host.executed().at(-1)).toEqual({ type: 'commit', message: 'Work', amend: false, all: false, skipHooks: true });
    expect(screen.getByRole('checkbox', { name: 'Skip checks' })).not.toBeChecked();
  });

  it('doesn’t offer skipping to beginners', async () => {
    await sidebar({ staged: [{ path: 'a', kind: 'modified' }] });
    expect(screen.queryByRole('checkbox', { name: 'Skip checks' })).toBeNull();
  });
});
