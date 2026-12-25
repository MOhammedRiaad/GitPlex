import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingSubmodules, readSubmodules } from '../../src/core/git/submodules';
import { gitSupports } from '../helpers/gitVersion';
import { repoWithSubmodule } from '../helpers/special';
import { TestRepo } from '../helpers/testRepo';

const path = 'libs/library';
const update = { type: 'updateSubmodules' as const, paths: [path], latest: false };

/** A fresh copy of the project, where the library isn’t downloaded yet. */
async function clone() {
  const { test: origin, library } = await repoWithSubmodule();
  return { test: await TestRepo.clone(origin), origin, library };
}

describe('downloading repositories inside this one', () => {
  it('notices the missing ones, and gets the recorded version', async () => {
    const { test, library } = await clone();
    await library.commitFile('library.txt', 'two\n', 'Second version');
    expect((await test.service.state()).missingSubmodules).toEqual([path]);
    expect(await readSubmodules(test.repo)).toMatchObject([{ path, url: './../library', status: 'missing' }]);
    await test.performOk(update);
    expect(await test.read(`${path}/library.txt`)).toBe('one\n');
    expect(await missingSubmodules(test.repo)).toEqual([]);
    expect(await readSubmodules(test.repo)).toMatchObject([{ status: 'recorded', changes: 0, branch: null }]);
    expect(await test.plan(update)).toMatchObject({ ok: false });
  });

  it.runIf(gitSupports(2, 28))('gets the newest version, which then shows up as a change', async () => {
    const { test, library } = await clone();
    await library.commitFile('library.txt', 'two\n', 'Second version');
    await test.performOk({ ...update, latest: true });
    expect(await test.read(`${path}/library.txt`)).toBe('two\n');
    expect(await readSubmodules(test.repo)).toMatchObject([{ status: 'different' }]);
    expect((await test.service.state()).unstaged).toMatchObject([{ path, submodule: true }]);
    await test.performOk(update);
    expect(await test.read(`${path}/library.txt`)).toBe('one\n');
  });

  it.skipIf(gitSupports(2, 28))('says what an older Git needs to get the newest version', async () => {
    const { test } = await clone();
    expect(await test.perform({ ...update, latest: true })).toMatchObject({
      status: 'failed',
      suggestion: expect.stringContaining('.gitmodules'),
    });
    await test.git('config', '--file', '.gitmodules', `submodule.${path}.branch`, 'main');
    await test.performOk({ ...update, latest: true });
  });

  it('warns before leaving behind commits that only exist there', async () => {
    const { test } = await clone();
    await test.performOk(update);
    const inside = join(test.root, path);
    await test.runner.run(inside, ['commit', '--quiet', '--allow-empty', '-m', 'Made here']);
    const planned = await test.plan(update);
    expect(planned).toMatchObject({ plan: { risk: 'caution', commits: { total: 1, items: [{ subject: 'Made here' }] } } });
    // A branch holds on to them.
    await test.runner.run(inside, ['branch', 'keep']);
    expect(await test.plan(update)).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
  });

  it('doesn’t touch one with uncommitted changes', async () => {
    const { test } = await repoWithSubmodule();
    await test.write(`${path}/library.txt`, 'edited\n');
    const refused = { ok: false, problem: expect.stringContaining('uncommitted changes') };
    expect(await test.plan({ ...update, latest: true })).toMatchObject(refused);
    expect(await test.plan({ type: 'removeSubmodule', path })).toMatchObject(refused);
  });

  it.runIf(gitSupports(2, 28))('follows the project to a new address', async () => {
    const { test, library } = await clone();
    await test.performOk(update);
    const moved = await TestRepo.clone(library);
    await moved.commitFile('library.txt', 'moved\n', 'From the new address');
    await test.git('config', '--file', '.gitmodules', `submodule.${path}.url`, moved.root);
    const latest = { ...update, latest: true };
    expect(await test.plan(latest)).toMatchObject({ plan: { steps: [{ args: ['submodule', 'sync', '--recursive', '--', path] }, {}] } });
    await test.performOk(latest);
    expect(await test.read(`${path}/library.txt`)).toBe('moved\n');
  });

  it('knows nothing about a project without any', async () => {
    const test = await TestRepo.create();
    expect(await readSubmodules(test.repo)).toEqual([]);
    // The list can name folders that aren’t in the project.
    await test.write('.gitmodules', '[submodule "x"]\n\tpath = x\n\turl = ../x\n');
    expect(await missingSubmodules(test.repo)).toEqual([]);
  });
});
