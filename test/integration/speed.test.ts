import { existsSync } from 'node:fs';
import { describe, expect, it, onTestFinished } from 'vitest';
import { hasWatcher, readSettings, speedFrom, watcherUnavailable } from '../../src/core/git/settings';
import { readSetup } from '../../src/core/git/setup';
import type { PreferenceName } from '../../src/shared/types';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

const set = (name: PreferenceName, enabled: boolean) => ({ type: 'setPreference', name, enabled }) as const;
const own = (test: TestRepo, setting: string) => test.git('config', '--local', '--get', setting).catch(() => null);

/** Never leaves a watcher running, which would also keep the folder from being removed. */
function stopWatching(test: TestRepo, folder = test.root) {
  onTestFinished(async () => {
    await test.runner.run(folder, ['fsmonitor--daemon', 'stop']).catch(() => undefined);
  });
}
const running = (test: TestRepo, folder = test.root) =>
  test.runner.run(folder, ['fsmonitor--daemon', 'status']).then(
    () => true,
    () => false,
  );

describe('settings for large projects', () => {
  it.each([
    ['untrackedCache', 'core.untrackedCache'],
    ['commitGraph', 'fetch.writeCommitGraph'],
  ] as const)('switches %s for this project only', async (name, setting) => {
    const test = await TestRepo.create();
    const global = await test.git('config', '--global', '--list');
    const planned = await test.plan(set(name, true));
    expect(planned.ok && planned.plan.steps.map((step) => step.command)).toEqual([`git config --local ${setting} true`]);
    await test.performOk(set(name, true));
    expect(await own(test, setting)).toBe('true');
    expect((await readSetup(test.repo)).speed).toMatchObject({ ok: true, value: expect.arrayContaining([{ name, enabled: true }]) });
    await test.performOk(set(name, false));
    expect(await own(test, setting)).toBe('false');
    expect(await test.git('config', '--global', '--list')).toBe(global);
  });

  it('leaves another file watcher as it is', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'core.fsmonitor', '.git/hooks/watchman');
    for (const enabled of [true, false]) expect((await test.plan(set('fileWatcher', enabled))).ok).toBe(false);
    expect(await own(test, 'core.fsmonitor')).toBe('.git/hooks/watchman');
  });

  it('says why the file watcher isn’t there', async () => {
    expect(watcherUnavailable(undefined, [2, 36, 0], 'win32')).toBe('This needs Git 2.37 or newer.');
    expect(watcherUnavailable(undefined, [2, 50, 0], 'linux')).toContain('Windows and Mac');
    expect(watcherUnavailable('true', [3, 0, 0], 'darwin')).toBeNull();
    const test = await TestRepo.create();
    const [watcher] = speedFrom(await readSettings(test.repo), [2, 25, 0], 'win32');
    expect(watcher).toMatchObject({ name: 'fileWatcher', enabled: false, unavailable: 'This needs Git 2.37 or newer.' });
  });
});

describe('the file watcher', () => {
  it('can be switched on and off, and doesn’t keep running', async (context) => {
    const test = await TestRepo.create();
    context.skip(!hasWatcher(test.repo.gitVersion, process.platform), 'This Git has no file watcher.');
    stopWatching(test);
    await test.performOk(set('fileWatcher', true));
    expect(await own(test, 'core.fsmonitor')).toBe('true');
    // Starts it, and returns although it goes on running.
    await test.service.state();
    expect(await running(test)).toBe(true);
    await test.performOk(set('fileWatcher', false));
    expect(await running(test)).toBe(false);
    // Nothing to stop isn’t a problem.
    await test.performOk(set('fileWatcher', false));
  });

  it('doesn’t keep a folder from being removed', async (context) => {
    const test = await TestRepo.create();
    context.skip(!hasWatcher(test.repo.gitVersion, process.platform), 'This Git has no file watcher.');
    const other = `${await temporaryFolder()}/other`;
    stopWatching(test);
    await test.git('worktree', 'add', '--quiet', '-b', 'side', other);
    await test.performOk(set('fileWatcher', true));
    await test.runner.run(other, ['status']);
    expect(await running(test, other)).toBe(true);
    const { path } = (await test.service.state()).worktrees.find((tree) => !tree.current)!;
    await test.performOk({ type: 'removeWorktree', path });
    expect(existsSync(other)).toBe(false);
  });

  it('is stopped in the other folders of the project too', async (context) => {
    const test = await TestRepo.create();
    context.skip(!hasWatcher(test.repo.gitVersion, process.platform), 'This Git has no file watcher.');
    const other = `${await temporaryFolder()}/other folder`;
    stopWatching(test);
    stopWatching(test, other);
    await test.git('worktree', 'add', '--quiet', '-b', 'side', other);
    await test.performOk(set('fileWatcher', true));
    await test.git('status');
    await test.runner.run(other, ['status']);
    expect(await running(test, other)).toBe(true);
    await test.performOk(set('fileWatcher', false));
    expect(await running(test)).toBe(false);
    expect(await running(test, other)).toBe(false);
  });
});
