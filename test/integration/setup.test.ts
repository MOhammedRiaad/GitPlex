import { describe, expect, it } from 'vitest';
import { readSetup } from '../../src/core/git/setup';
import { repoWithSubmodule } from '../helpers/special';
import { TestRepo } from '../helpers/testRepo';

describe('the setup page', () => {
  it('shows the other parts when one can’t be read', async () => {
    const test = await TestRepo.create();
    await test.write('.gitmodules', '<<<<<<< HEAD\n');
    const setup = await readSetup(test.repo);
    expect(setup.submodules).toEqual({ ok: false, problem: expect.any(String) });
    expect(setup).toMatchObject({ folders: { ok: true }, largeFiles: { ok: true }, hooks: { ok: true }, signing: { ok: true } });
  });

  it('and everything else keep working with a conflict in the list of submodules', async () => {
    const { test } = await repoWithSubmodule();
    const list = (await test.read('.gitmodules'))!;
    await test.git('switch', '--quiet', '-c', 'other');
    await test.commitFile('.gitmodules', list.replace('../library', '../theirs'));
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('.gitmodules', list.replace('../library', '../ours'));
    expect(await test.perform({ type: 'merge', source: 'other', strategy: 'auto' })).toMatchObject({ status: 'conflicts', files: ['.gitmodules'] });
    expect(await test.service.state()).toMatchObject({ inProgress: 'merge', missingSubmodules: [] });
    await test.performOk({ type: 'resolve', paths: ['.gitmodules'], side: 'ours' });
    await test.performOk({ type: 'continue' });
    expect(await test.read('.gitmodules')).toContain('../ours');
  });

  it('works in a repository without commits', async () => {
    const test = await TestRepo.create({ commit: false });
    const setup = await readSetup(test.repo);
    expect(Object.values(setup).map((section) => section.ok)).toEqual([true, true, true, true, true]);
  });
});
