import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { gitSupports } from '../helpers/gitVersion';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';

const MINE = 'PASSWORD=mine\n';

/** The branch `other` has a file that Git ignores on main, where it’s on disk with other content. */
async function ignoredHere(mine = MINE) {
  const test = await TestRepo.create();
  await test.git('switch', '--quiet', '-c', 'other');
  const other = await test.commitFile('config/.env', 'PASSWORD=example\n', 'Add example');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile('.gitignore', '.env\nbuild\n', 'Ignore settings');
  await test.write('config/.env', mine);
  return { test, other };
}

describe('files that Git ignores', () => {
  /** Git only replaces ignored files here since 2.34. */
  const LATER: [string, (other: string) => OperationRequest][] = [
    ['merging', () => ({ type: 'merge', source: 'other', strategy: 'auto' })],
    ['copying a commit', (commit) => ({ type: 'cherryPick', commit })],
    ['moving the branch', (commit) => ({ type: 'moveBranch', commit, keep: 'uncommitted' })],
  ];

  it.each<[string, (other: string) => OperationRequest]>([
    ...(gitSupports(2, 34) ? LATER : []),
    ['switching', () => ({ type: 'switchBranch', branch: 'other' })],
    ['going to a commit', (commit) => ({ type: 'checkoutCommit', commit })],
    ['starting a branch', (startPoint) => ({ type: 'createBranch', name: 'new', startPoint, checkout: true })],
    ['getting a file', (commit) => ({ type: 'takeVersion', commit, paths: ['config/.env'] })],
  ])('come back with undo and Recover after %s', async (_what, request) => {
    const { test, other } = await ignoredHere();
    const planned = await test.plan(request(other));
    expect(planned).toMatchObject({
      ok: true,
      plan: { risk: 'caution', warnings: expect.arrayContaining([expect.stringContaining('This replaces config/.env, which Git ignores here. Undo and Recover have your copy.')]) },
    });
    const before = await test.fingerprint();
    await test.performOk(request(other));
    expect(await test.read('config/.env')).toBe('PASSWORD=example\n');
    await test.performOk({ type: 'undo' });
    expect(await test.read('config/.env')).toBe(MINE);
    expect(await test.fingerprint()).toBe(before);
    // Redo would replace it once more, without a restore point.
    expect(await test.plan({ type: 'redo' })).toMatchObject({ ok: false, problem: expect.stringContaining('config/.env') });
  });

  it.skipIf(gitSupports(2, 34)).each(LATER)('stop an older Git from %s, and nothing changes', async (_what, request) => {
    const { test, other } = await ignoredHere();
    const before = await test.fingerprint();
    expect(await test.perform(request(other))).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('files that you already have here'),
    });
    expect(await test.read('config/.env')).toBe(MINE);
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).inProgress).toBeNull();
  });

  it('are in Recover after going back and forth', async () => {
    const { test } = await ignoredHere();
    await test.performOk({ type: 'switchBranch', branch: 'other' });
    await test.performOk({ type: 'switchBranch', branch: 'main' });
    expect(await test.read('config/.env')).toBeNull();
    const entry = (await test.service.recovery()).entries.find(({ label }) => label.includes('other'))!;
    expect((await test.service.recoveryFiles(entry.id)).map((file) => file.path)).toContain('config/.env');
    await test.performOk({ type: 'restoreFiles', entry: entry.id, paths: ['config/.env'] });
    expect(await test.read('config/.env')).toBe(MINE);
  });

  it('say clearly when they’re too large to bring back', async () => {
    const { test } = await ignoredHere('x'.repeat(MAX_FILE_SIZE + 1));
    expect(await test.plan({ type: 'switchBranch', branch: 'other' })).toMatchObject({
      plan: { risk: 'danger', warnings: [expect.stringContaining('Save a copy first')] },
    });
  });

  it('only matter when something takes their place', async () => {
    const { test } = await ignoredHere();
    await test.git('branch', 'same');
    await test.write('build/out.js', '1\n');
    expect(await test.plan({ type: 'switchBranch', branch: 'same' })).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
    await test.remove('config');
    expect(await test.plan({ type: 'switchBranch', branch: 'other' })).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
  });

  it('are noticed when a folder and a file trade places', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'other');
    await test.commitFile('build', 'a file\n');
    await test.git('switch', '--quiet', 'main');
    await test.git('switch', '--quiet', '-c', 'third');
    await test.commitFile('cache/x/y.txt', 'y\n');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('.gitignore', 'build\ncache\n');
    await test.write('build/[out].js', 'mine\n');
    await test.write('cache', 'mine\n');
    const before = await test.fingerprint();
    for (const [branch, path] of [['other', 'build/[out].js'], ['third', 'cache']] as const) {
      const request: OperationRequest = { type: 'switchBranch', branch };
      expect(await test.plan(request)).toMatchObject({ plan: { warnings: [expect.stringContaining(path)] } });
      const result = await test.perform(request);
      if (result.status === 'done') await test.performOk({ type: 'undo' });
      expect(await test.read(path)).toBe('mine\n');
      expect(await test.fingerprint()).toBe(before);
    }
  });

  it('stop actions that would only pass by and delete them', async () => {
    const test = await TestRepo.create();
    const old = await test.commitFile('.env', 'old\n', 'By mistake');
    await test.git('rm', '--quiet', '--cached', '.env');
    await test.commitFile('.gitignore', '.env\n', 'Not anymore');
    const last = await test.commitFile('a.txt', 'a\n', 'Last');
    await test.write('.env', MINE);
    const first = await test.git('rev-parse', `${old}~1`);
    await test.git('branch', 'side', first);
    const refused = { ok: false, problem: expect.stringContaining('Git ignores .env, but older commits have that file') };
    const range = (await test.git('rev-list', '--reverse', `${first}..HEAD`)).split('\n');
    const items = range.map((commit) => ({ commit, action: 'pick' as const }));
    expect(await test.plan({ type: 'rebase', base: first, items: [{ ...items[0]!, action: 'reword', message: 'New' }, ...items.slice(1)] })).toMatchObject(refused);
    expect(await test.plan({ type: 'bisectStart', good: first })).toMatchObject(refused);
    await test.git('switch', '--quiet', 'side');
    await test.commitFile('side.txt', '1\n');
    await test.git('switch', '--quiet', 'main');
    await test.write('.env', MINE);
    expect(await test.plan({ type: 'merge', source: 'side', strategy: 'rebase' })).toMatchObject(refused);
    expect(await test.plan({ type: 'merge', source: 'side', strategy: 'auto' })).toMatchObject({ ok: true, plan: { warnings: [] } });
    await test.write('b.txt', 'b\n');
    await test.git('add', '--all');
    expect(await test.plan({ type: 'addToCommit', commit: old })).toMatchObject(refused);
    // Newer commits never had it.
    await test.performOk({ type: 'addToCommit', commit: last });
    expect(await test.read('.env')).toBe(MINE);
    const items2 = [{ commit: await test.git('rev-parse', 'HEAD'), action: 'reword' as const, message: 'Better' }];
    await test.performOk({ type: 'rebase', base: await test.git('rev-parse', 'HEAD~1'), items: items2 });
    expect(await test.read('.env')).toBe(MINE);
  });
});
