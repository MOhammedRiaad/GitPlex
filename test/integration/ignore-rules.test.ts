import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

/** Only main has a .gitignore, so the same files are ignored on main and new on `plain`. */
async function rulesOnMain() {
  const test = await TestRepo.create();
  await test.git('branch', 'plain');
  await test.commitFile('.gitignore', 'modules\n*.log\n', 'Ignore');
  await test.write('modules/[a]/index.js', 'module\n');
  await test.write('folder/debug.log', 'log\n');
  await test.write('folder/new.txt', 'new\n');
  return test;
}
const files = (test: TestRepo) =>
  Promise.all(['modules/[a]/index.js', 'folder/debug.log', 'folder/new.txt'].map((path) => test.read(path)));
const ALL = ['module\n', 'log\n', 'new\n'];

describe('when the rules for ignored files change', () => {
  it.each<[string, string, OperationRequest]>([
    ['to a branch without them', 'main', { type: 'switchBranch', branch: 'plain' }],
    ['to a branch with them', 'plain', { type: 'switchBranch', branch: 'main' }],
    ['by merging them', 'plain', { type: 'merge', source: 'main', strategy: 'auto' }],
  ])('undo and redo leave every file alone, going %s', async (_how, from, request) => {
    const test = await rulesOnMain();
    if (from !== 'main') await test.git('switch', '--quiet', from);
    const before = await test.fingerprint();
    await test.performOk(request);
    const after = await test.fingerprint();
    expect(await files(test)).toEqual(ALL);
    expect(await test.plan({ type: 'undo' })).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
    await test.performOk({ type: 'undo' });
    expect(await files(test)).toEqual(ALL);
    expect(await test.fingerprint()).toBe(before);
    expect(await test.plan({ type: 'redo' })).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
    await test.performOk({ type: 'redo' });
    expect(await files(test)).toEqual(ALL);
    expect(await test.fingerprint()).toBe(after);
    await test.performOk({ type: 'undo' });
    expect(await files(test)).toEqual(ALL);
  });

  it('undo still takes away what an action really added', async () => {
    const test = await rulesOnMain();
    await test.performOk({ type: 'stash', message: '', untracked: true });
    expect(await files(test)).toEqual(['module\n', 'log\n', null]);
    const stash = (await test.service.state()).stashes[0]!.oid;
    await test.performOk({ type: 'applyStash', stash, keep: true });
    expect(await files(test)).toEqual(ALL);
    await test.performOk({ type: 'undo' });
    expect(await files(test)).toEqual(['module\n', 'log\n', null]);
  });
});
