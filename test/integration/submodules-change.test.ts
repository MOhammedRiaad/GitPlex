import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingSubmodules } from '../../src/core/git/submodules';
import { repoWithSubmodule } from '../helpers/special';
import { TestRepo } from '../helpers/testRepo';

const path = 'libs/library';
const update = { type: 'updateSubmodules' as const, paths: [path], latest: false };

const inside = (test: TestRepo, ...args: string[]) => test.runner.run(join(test.root, path), args);

/** A fresh copy of the project, where the library isn’t downloaded yet. */
async function clone() {
  const { test: origin, library } = await repoWithSubmodule();
  return { test: await TestRepo.clone(origin), origin, library };
}

describe('adding a repository', () => {
  it('names the folder after the address, and stages it', async () => {
    const library = await TestRepo.create();
    const test = await TestRepo.create();
    await test.performOk({ type: 'addSubmodule', url: library.root, folder: '' });
    expect(await test.read('project/README.md')).toBe('hello\n');
    expect((await test.service.state()).staged.map((file) => file.path)).toEqual(['.gitmodules', 'project']);
  });

  it('refuses a folder that’s taken', async () => {
    const { test, library } = await repoWithSubmodule();
    const add = (folder: string) => test.plan({ type: 'addSubmodule', url: library.root, folder });
    expect(await add(path)).toMatchObject({ ok: false });
    expect(await add('README.md')).toMatchObject({ ok: false });
    expect(await add('../outside')).toMatchObject({ ok: false });
    expect(await add('other')).toMatchObject({ ok: true });
  });

  it('says what’s wrong with an address that doesn’t work', async () => {
    const test = await TestRepo.create();
    const result = await test.perform({ type: 'addSubmodule', url: join(test.root, 'nothing-here'), folder: 'x' });
    expect(result).toMatchObject({ status: 'failed' });
    expect(await test.git('status', '--porcelain')).toBe('');
  });
});

describe('removing a repository', () => {
  const remove = { type: 'removeSubmodule', path } as const;

  it('takes the folder and the address out, and undo brings the entry back', async () => {
    const { test } = await repoWithSubmodule();
    const before = await test.git('ls-files', '--stage');
    await test.performOk(remove);
    expect(await test.git('status', '--porcelain')).toBe(`M  .gitmodules\nD  ${path}`);
    expect(await readdir(join(test.root, 'libs')).catch(() => [])).toEqual([]);
    await test.performOk({ type: 'undo' });
    expect(await test.git('ls-files', '--stage')).toBe(before);
    expect((await test.service.state()).missingSubmodules).toEqual([path]);
    await test.performOk(update);
    expect(await test.read(`${path}/library.txt`)).toBe('one\n');
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('works for one that isn’t downloaded, that moved, or that was just added', async () => {
    const { test } = await clone();
    await test.performOk(remove);
    expect(await missingSubmodules(test.repo)).toEqual([]);

    const { test: moved, library } = await repoWithSubmodule();
    await library.commitFile('library.txt', 'two\n', 'Second version');
    await inside(moved, 'pull', '--quiet');
    await moved.performOk(remove);
    expect(await moved.read(`${path}/library.txt`)).toBeNull();

    const fresh = await TestRepo.create();
    await fresh.performOk({ type: 'addSubmodule', url: library.root, folder: path });
    await fresh.performOk(remove);
    expect(await fresh.read(`${path}/library.txt`)).toBeNull();
  });

  it('warns about ignored files, which go for good', async () => {
    const { test, library } = await repoWithSubmodule();
    await library.commitFile('.gitignore', '*.local\n');
    await inside(test, 'pull', '--quiet');
    await test.write(`${path}/secret.local`, 'x\n');
    expect(await test.plan(remove)).toMatchObject({ plan: { risk: 'danger', files: { paths: ['secret.local'] } } });
  });

  it('works for a folder whose name looks like a pattern', async () => {
    const library = await TestRepo.create();
    const test = await TestRepo.create();
    for (const folder of ['[a]', 'a']) await test.performOk({ type: 'addSubmodule', url: library.root, folder });
    await test.git('commit', '--quiet', '-m', 'Add two');
    await test.performOk({ type: 'removeSubmodule', path: '[a]' });
    expect(await test.read('a/README.md')).toBe('hello\n');
    expect(await test.read('[a]/README.md')).toBeNull();
  });
});
