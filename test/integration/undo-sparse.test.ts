import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { sparseRepo } from '../helpers/special';
import type { TestRepo } from '../helpers/testRepo';

/** The branch `other` changes a hidden file, adds one and deletes one, and changes a visible one. */
async function otherBranch(test: TestRepo) {
  await test.git('sparse-checkout', 'disable');
  await test.git('switch', '--quiet', '-c', 'other');
  await test.commitFile('docs/guide.txt', 'other\n');
  await test.commitFile('docs/second.txt', 'second\n');
  await test.git('rm', '--quiet', 'media/raw/a.txt');
  await test.commitFile('app/main.txt', 'other\n');
  await test.git('switch', '--quiet', 'main');
  await test.git('sparse-checkout', 'init', '--cone');
  await test.git('sparse-checkout', 'set', 'app');
}

describe('undo when only some folders are on disk', () => {
  it('leaves the other folders alone after a commit', async () => {
    const test = await sparseRepo();
    await test.write('app/main.txt', 'changed\n');
    await test.write('app/new.txt', 'new\n');
    await roundTrip(test, { type: 'commit', message: 'Work', amend: false, all: true });
    expect(await test.read('docs/guide.txt')).toBeNull();
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('doesn’t put hidden files on disk when a branch changed, added or deleted them', async () => {
    const test = await sparseRepo();
    await otherBranch(test);
    await roundTrip(test, { type: 'switchBranch', branch: 'other' });
    await test.performOk({ type: 'undo' });
    await roundTrip(test, { type: 'merge', source: 'other', strategy: 'no-ff' });
    expect(await test.read('docs/guide.txt')).toBeNull();
    expect(await test.read('docs/second.txt')).toBeNull();
    expect(await test.read('media/raw/a.txt')).toBeNull();
  });

  it('hides a file again that a conflict had put on disk', async () => {
    const test = await sparseRepo();
    await otherBranch(test);
    const blob = await test.git('hash-object', '-w', 'README.md');
    await test.git('update-index', '--cacheinfo', `100644,${blob},docs/guide.txt`);
    await test.git('update-index', '--skip-worktree', 'docs/guide.txt');
    await test.git('commit', '--quiet', '-m', 'Change the guide here too');
    const before = await test.fingerprint();
    const merged = await test.perform({ type: 'merge', source: 'other', strategy: 'auto' });
    expect(merged).toMatchObject({ status: 'conflicts' });
    expect(await test.read('docs/guide.txt')).toContain('<<<<<<<');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('follows the folders you chose since', async () => {
    const test = await sparseRepo();
    await otherBranch(test);
    await test.performOk({ type: 'switchBranch', branch: 'other' });
    await test.git('sparse-checkout', 'set', 'docs');
    await test.performOk({ type: 'undo' });
    expect(await test.read('docs/guide.txt')).toBe('docs/guide.txt\n');
    expect(await test.read('app/main.txt')).toBeNull();
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('keeps what was staged since, and the other folders hidden', async () => {
    const test = await sparseRepo();
    await test.write('app/main.txt', 'changed\n');
    await test.performOk({ type: 'discard', paths: ['app/main.txt'] });
    await test.write('app/new.txt', 'new\n');
    await test.git('add', 'app/new.txt');
    await test.performOk({ type: 'undo' });
    expect(await test.git('status', '--porcelain')).toBe(' M app/main.txt\nA  app/new.txt');
  });

  it('only offers to recover files that can be on disk', async () => {
    const test = await sparseRepo();
    await otherBranch(test);
    await test.performOk({ type: 'switchBranch', branch: 'other' });
    const [entry] = (await test.service.recovery()).entries;
    // The branch deleted a.txt, so it isn’t hidden now and can come back.
    const files = (await test.service.recoveryFiles(entry!.id)).map((file) => file.path);
    expect(files).toEqual(['app/main.txt', 'media/raw/a.txt']);
    await test.performOk({ type: 'restoreFiles', entry: entry!.id, paths: files });
    expect(await test.read('media/raw/a.txt')).toBe('media/raw/a.txt\n');
  });

  it('brings back discarded and stashed files', async () => {
    const test = await sparseRepo();
    await test.write('app/main.txt', 'changed\n');
    await roundTrip(test, { type: 'discard', paths: ['app/main.txt'] });
    await test.write('app/main.txt', 'changed\n');
    await roundTrip(test, { type: 'stash', message: '', untracked: true });
  });
});
