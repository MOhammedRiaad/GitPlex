import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Repository } from '../../src/core/git/repository';
import { OperationService } from '../../src/core/operations/service';
import { gitSupports } from '../helpers/gitVersion';
import { TestRepo } from '../helpers/testRepo';

const add = { type: 'addWorktree', branch: 'side', create: false, folder: '' } as const;
const slashes = (path: string) => path.replaceAll('\\', '/');

async function withFolder() {
  const test = await TestRepo.create();
  await test.git('branch', 'side');
  await test.performOk(add);
  const tree = (await test.service.state()).worktrees[1]!;
  return { test, tree, file: (name: string) => join(tree.path, name) };
}

describe('folders for branches', () => {
  it('opens a branch next to the project', async () => {
    const { test, tree } = await withFolder();
    expect(slashes(tree.path)).toBe(`${slashes(dirname(test.root))}/project-side`);
    const { worktrees } = await test.service.state();
    expect(worktrees).toMatchObject([
      { name: 'project', branch: 'main', main: true, current: true, missing: false },
      { name: 'project-side', branch: 'side', main: false, current: false, locked: false, missing: false },
    ]);
    // Seen from the other folder, that one is the current one.
    const other = new OperationService(await Repository.open(test.runner, tree.path), { maxFileSize: () => 1024 });
    expect((await other.state()).worktrees.map((item) => item.current)).toEqual([false, true]);
  });

  it('creates a new branch in a folder with a name of your choice', async () => {
    const test = await TestRepo.create();
    expect((await test.service.state()).worktrees).toEqual([]);
    await test.performOk({ type: 'addWorktree', branch: 'feature/log in', create: true, folder: '' }).catch(() => undefined);
    await test.performOk({ type: 'addWorktree', branch: 'feature/login', create: true, folder: 'My login' });
    expect((await test.service.state()).worktrees[1]).toMatchObject({ name: 'My login', branch: 'feature/login' });
    // From inside that folder, new ones still go next to the project.
    const inside = await Repository.open(test.runner, (await test.service.state()).worktrees[1]!.path);
    const service = new OperationService(inside, { maxFileSize: () => 1024 });
    const planned = await service.plan({ type: 'addWorktree', branch: 'x', create: true, folder: '' }, { mode: 'expert', preview: 'auto' });
    expect(planned).toMatchObject({ plan: { steps: [{ args: ['worktree', 'add', '-b', 'x', `${slashes(dirname(test.root))}/project-x`] }] } });
  });

  it('refuses places and branches that are taken', async () => {
    const { test } = await withFolder();
    await mkdir(join(dirname(test.root), 'taken'));
    const refused = async (request: Partial<typeof add> | object) =>
      expect(await test.plan({ ...add, ...request })).toMatchObject({ ok: false });
    await refused({});
    await refused({ branch: 'main' });
    await refused({ branch: 'missing' });
    await refused({ branch: 'new', create: true, folder: 'taken' });
    await refused({ branch: 'new', create: true, folder: '../outside' });
    expect(await test.plan({ type: 'switchBranch', branch: 'side' })).toMatchObject({ problem: expect.stringContaining('project-side') });
    expect(await test.plan({ type: 'deleteBranch', branch: 'side', force: false })).toMatchObject({ ok: false });
  });

  it('removes a folder and keeps its branch', async () => {
    const { test, tree } = await withFolder();
    expect(await test.plan({ type: 'removeWorktree', path: tree.path })).toMatchObject({ plan: { risk: 'safe' } });
    await test.performOk({ type: 'removeWorktree', path: tree.path });
    const state = await test.service.state();
    expect(state.worktrees).toEqual([]);
    expect(state.refs.map((ref) => ref.name)).toContain('side');
  });
});

describe('removing a folder with something in it', () => {
  it('refuses while there are uncommitted changes or something half done', async () => {
    const { test, tree, file } = await withFolder();
    await writeFile(file('new.txt'), 'work\n');
    const plan = () => test.plan({ type: 'removeWorktree', path: tree.path });
    expect(await plan()).toMatchObject({ problem: expect.stringContaining('1 file') });
    await rm(file('new.txt'));
    await test.git('worktree', 'lock', tree.path);
    // Older versions don’t list this. They still refuse, only later.
    if (gitSupports(2, 31)) expect(await plan()).toMatchObject({ problem: expect.stringContaining('locked') });
    else expect(await test.perform({ type: 'removeWorktree', path: tree.path })).toMatchObject({ status: 'failed' });
    await test.git('worktree', 'unlock', tree.path);

    await test.commitFile('README.md', 'ours\n');
    const inside = (...args: string[]) => test.runner.run(tree.path, args);
    await writeFile(file('README.md'), 'theirs\n');
    await inside('commit', '--quiet', '--all', '-m', 'Theirs');
    await inside('merge', 'main').catch(() => undefined);
    expect(await plan()).toMatchObject({ problem: expect.stringContaining('merge') });
  });

  it('names the ignored files that would be lost for good', async () => {
    const { test, tree, file } = await withFolder();
    await writeFile(join(test.root, '.git', 'info', 'exclude'), '.env\nbuild/\n');
    await writeFile(file('.env'), 'x\n');
    await mkdir(file('build'));
    await writeFile(file('build/out.js'), 'x\n');
    expect(await test.plan({ type: 'removeWorktree', path: tree.path })).toMatchObject({
      plan: { risk: 'danger', files: { paths: ['.env', 'build/'] } },
    });
  });

  it('warns about commits that no branch has', async () => {
    const { test, tree, file } = await withFolder();
    await test.runner.run(tree.path, ['switch', '--quiet', '--detach']);
    await writeFile(file('README.md'), 'more\n');
    await test.runner.run(tree.path, ['commit', '--quiet', '--all', '-m', 'Only here']);
    expect(await test.plan({ type: 'removeWorktree', path: tree.path })).toMatchObject({
      plan: { risk: 'danger', commits: { items: [{ subject: 'Only here' }], total: 1 } },
    });
  });

  it('forgets a folder that was deleted by hand', async () => {
    const { test, tree } = await withFolder();
    await rm(tree.path, { recursive: true });
    expect((await test.service.state()).worktrees[1]).toMatchObject({ missing: true });
    await test.performOk({ type: 'removeWorktree', path: tree.path });
    expect((await test.service.state()).worktrees).toEqual([]);
  });

  it('never removes the main or the current folder, or one it doesn’t know', async () => {
    const { test } = await withFolder();
    for (const tree of [...(await test.service.state()).worktrees.slice(0, 1), { path: dirname(test.root) }]) {
      expect(await test.plan({ type: 'removeWorktree', path: tree.path })).toMatchObject({ ok: false });
    }
  });
});
