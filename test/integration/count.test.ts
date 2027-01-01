import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { Controller, type Editor, type HostSettings } from '../../src/host/controller';
import type { ChangeCount } from '../../src/shared/changeCount';
import type { HostMessage } from '../../src/shared/protocol';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

/** A controller whose views are only connected when a test does that. */
function start(folders: string[]) {
  const settings: HostSettings = { mode: 'beginner', preview: 'auto', maxFileSize: 1e6, countChanges: true };
  const commands: string[][] = [];
  const runner = new GitRunner({ onCommand: ({ args }) => void commands.push([...args]) });
  // Counting needs no more of the editor than this.
  const editor = {
    settings: () => settings,
    folders: () => folders,
    pickRepository: vi.fn(async (repositories: unknown[]) => repositories.at(-1)),
  } as unknown as Editor;
  const controller = new Controller(runner, editor);
  const counts: (ChangeCount | null)[] = [];
  controller.onCount((count) => void counts.push(count));
  const connect = () => {
    const messages: HostMessage[] = [];
    const disconnect = controller.connect((message) => void messages.push(message), { primary: true });
    const state = () => messages.flatMap((message) => (message.kind === 'state' ? [message.state] : [])).at(-1);
    return { messages, state, disconnect };
  };
  const shown = () => counts.at(-1);
  /** Looks for the repositories, and waits for the count that discovering doesn’t wait for. */
  const discover = async () => {
    await controller.discover();
    await controller.refresh();
  };
  return { controller, settings, commands, counts, shown, connect, discover };
}

async function repository(name = 'a.txt') {
  const test = await TestRepo.create();
  await test.commitFile(name, 'one\ntwo\nthree\nfour\n');
  return test;
}

describe('counting changed files without a view', () => {
  it('follows edits, staging and commits', async () => {
    const test = await repository();
    const { controller, shown, discover } = start([test.root]);
    await discover();
    expect(shown()).toBeNull();

    await test.write('a.txt', 'changed\n');
    await controller.refresh();
    expect(shown()).toEqual({ value: 1, tooltip: '1 changed file' });

    await test.git('add', 'a.txt');
    await controller.refresh();
    expect(shown()).toEqual({ value: 1, tooltip: '1 changed file, staged' });

    await test.git('commit', '--quiet', '--message', 'Change');
    await controller.refresh();
    expect(shown()).toBeNull();
  });

  it('doesn’t make starting up wait for the count', async () => {
    const test = await repository();
    await test.write('new.txt', 'n');
    const { controller, counts, shown } = start([test.root]);
    await controller.discover();
    expect(counts).toEqual([]);
    await expect.poll(shown, { timeout: 10_000 }).toEqual({ value: 1, tooltip: '1 changed file' });
  });

  it('runs one Git command, which takes no lock, and shares calls that overlap', async () => {
    const test = await repository();
    const { controller, commands, shown, discover } = start([test.root]);
    await discover();
    await test.write('new.txt', 'n');
    const index = join(test.root, '.git', 'index.lock');
    await test.write('.git/index.lock', '');
    commands.length = 0;
    await controller.refresh();
    expect(commands.map(([command]) => command)).toEqual(['status']);
    expect(shown()?.value).toBe(1);

    commands.length = 0;
    await Promise.all([controller.refresh(), controller.refresh(), controller.refresh()]);
    expect(commands.map(([command]) => command)).toEqual(['status', 'status']);
    await rm(index);
  });

  it('names the repository when several are open, and follows the chosen one', async () => {
    const [first, second] = [await repository(), await repository()];
    await first.write('new.txt', 'n');
    await second.write('new.txt', 'n');
    await second.write('more.txt', 'm');
    const { controller, shown, discover } = start([first.root, second.root]);
    await discover();
    const name = () => controller.repository!.name;
    expect(shown()).toEqual({ value: 1, tooltip: `1 changed file in ${name()}` });
    await controller.selectRepository();
    expect(shown()).toEqual({ value: 2, tooltip: `2 changed files in ${name()}` });
  });

  it('drops the count of a repository that isn’t the chosen one anymore', async () => {
    const [first, second] = [await repository(), await repository()];
    await first.write('new.txt', 'n');
    const { controller, counts, discover } = start([first.root, second.root]);
    await discover();
    counts.length = 0;
    const counting = controller.refresh();
    await controller.selectRepository();
    await counting;
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every((count) => count === null)).toBe(true);
  });

  it('shows nothing without a repository, or when Git fails', async () => {
    const folder = await temporaryFolder();
    const none = start([folder]);
    await none.discover();
    expect(none.shown()).toBeNull();

    const test = await repository();
    await test.write('new.txt', 'n');
    const broken = start([test.root]);
    await broken.discover();
    expect(broken.shown()?.value).toBe(1);
    await test.write('.git/index', 'not an index');
    await expect(broken.controller.refresh()).resolves.toBeUndefined();
    expect(broken.shown()).toBeNull();
  });

  it('runs no Git command while counting is off, and counts at once when it’s turned on', async () => {
    const test = await repository();
    await test.write('new.txt', 'n');
    const { controller, settings, commands, shown, discover } = start([test.root]);
    await discover();
    expect(shown()?.value).toBe(1);

    settings.countChanges = false;
    commands.length = 0;
    await controller.updateCount();
    expect(shown()).toBeNull();
    await controller.refresh();
    expect(commands).toEqual([]);

    settings.countChanges = true;
    await controller.updateCount();
    expect(shown()?.value).toBe(1);
  });

  it('shows nothing when counting is turned off while Git runs', async () => {
    const test = await repository();
    await test.write('new.txt', 'n');
    const { controller, settings, counts, discover } = start([test.root]);
    await discover();
    counts.length = 0;
    const counting = controller.refresh();
    settings.countChanges = false;
    await counting;
    expect(counts).toEqual([null]);
  });
});

describe('counting changed files with a view', () => {
  it('still gives a view that connects later a fresh state', async () => {
    const test = await repository();
    const { controller, shown, connect, discover } = start([test.root]);
    await discover();
    await test.write('new.txt', 'n');
    await controller.refresh();
    expect(shown()?.value).toBe(1);
    const view = connect();
    await expect.poll(() => view.state(), { timeout: 10_000 }).toMatchObject({ status: 'ready', repo: { unstaged: [{ path: 'new.txt' }] } });
  });

  it('keeps the number when a view opens while it’s being counted', async () => {
    const test = await repository();
    const { controller, settings, shown, connect, discover } = start([test.root]);
    const view = connect();
    await discover();
    view.disconnect();
    settings.countChanges = false;
    await controller.updateCount();
    await test.write('new.txt', 'n');
    settings.countChanges = true;
    const counting = controller.updateCount();
    connect();
    await counting;
    expect(shown()?.value).toBe(1);
  });

  it('takes the count from the state, without another Git command', async () => {
    const test = await repository();
    const { controller, settings, commands, shown, connect } = start([test.root]);
    connect();
    await controller.discover();
    await test.write('new.txt', 'n');
    commands.length = 0;
    await controller.refresh();
    expect(shown()).toEqual({ value: 1, tooltip: '1 changed file' });
    expect(commands.filter(([command]) => command === 'status')).toHaveLength(1);

    commands.length = 0;
    settings.countChanges = false;
    await controller.updateCount();
    expect(shown()).toBeNull();
    settings.countChanges = true;
    await controller.updateCount();
    expect(shown()?.value).toBe(1);
    expect(commands).toEqual([]);
  });

  it('counts again when the last view closed during a read', async () => {
    const test = await repository();
    const { controller, commands, shown, connect } = start([test.root]);
    const view = connect();
    await controller.discover();
    await test.write('new.txt', 'n');
    commands.length = 0;
    const reading = controller.refresh();
    view.disconnect();
    await reading;
    await expect.poll(() => shown()?.value, { timeout: 10_000 }).toBe(1);
    await expect.poll(() => commands.filter(([command]) => command === 'status').length).toBe(2);
  });

  it('shows the same number with and without a view', async () => {
    const test = await TestRepo.create();
    const text = (word: string) => `${word}\n`.repeat(8);
    for (const name of ['twice', 'old', 'gone', 'both', 'kept']) await test.write(`${name}.txt`, text(name));
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '--message', 'Start');
    await test.git('switch', '--quiet', '--create', 'other');
    await test.commitFile('both.txt', 'theirs\n', 'Theirs');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('both.txt', 'ours\n', 'Ours');
    await expect(test.git('merge', 'other')).rejects.toThrow();
    await test.write('twice.txt', text('staged'));
    await test.git('add', 'twice.txt');
    await test.write('twice.txt', text('again'));
    await test.git('mv', 'old.txt', 'renamed.txt');
    await test.write('untracked/one.txt', '1');
    await test.write('untracked/two.txt', '2');
    await rm(join(test.root, 'gone.txt'));
    // Kept to yourself, so no list has it.
    await test.git('update-index', '--skip-worktree', 'kept.txt');
    await test.write('kept.txt', 'mine\n');

    const { controller, shown, connect, discover } = start([test.root]);
    await discover();
    const without = shown();
    expect(without).toEqual({ value: 6, tooltip: '6 changed files, 1 of them staged, 1 with a conflict' });
    const view = connect();
    await expect.poll(() => view.state()?.status, { timeout: 10_000 }).toBe('ready');
    expect(shown()).toEqual(without);
    await controller.refresh();
    expect(shown()).toEqual(without);
  });
});
