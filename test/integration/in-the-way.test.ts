import { describe, expect, it, vi } from 'vitest';
import { RestorePointStore } from '../../src/core/undo/restorePoints';
import { gitSupports } from '../helpers/gitVersion';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';

/** Someone deleted the file `data` and made a folder with that name, and then discarded the deletion. */
async function folderInsteadOfFile() {
  const test = await TestRepo.create();
  await test.commitFile('.gitignore', '*.log\n');
  await test.commitFile('data', 'a file\n');
  return test;
}

describe('when a file and a folder trade places', () => {
  it('undo doesn’t delete ignored files in a folder that it would replace', async () => {
    const test = await folderInsteadOfFile();
    await test.remove('data');
    await test.performOk({ type: 'commit', message: 'Delete data', amend: false, all: true });
    await test.write('data/notes.txt', 'mine\n');
    await test.write('data/precious.log', 'only here\n');
    // The commit only changed what Git tracks, so undo leaves the folder alone.
    expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: true });
    await test.performOk({ type: 'undo' });
    expect(await test.read('data/precious.log')).toBe('only here\n');
    expect(await test.read('data/notes.txt')).toBe('mine\n');
  });

  it('undo refuses while such files are in the way, and works once they’re gone', async () => {
    const test = await folderInsteadOfFile();
    await test.write('data', 'edited\n');
    await test.performOk({ type: 'discard', paths: ['data'] });
    await test.remove('data');
    await test.write('data/precious.log', 'only here\n');
    const before = await test.fingerprint();
    expect(await test.plan({ type: 'undo' })).toMatchObject({
      ok: false,
      problem: expect.stringContaining('data/precious.log'),
      suggestion: expect.stringContaining('Move them'),
    });
    expect(await test.fingerprint()).toBe(before);
    await test.remove('data');
    await test.performOk({ type: 'undo' });
    expect(await test.read('data')).toBe('edited\n');
  });

  it('undo and redo stay possible when a folder only has files that Git tracks', async () => {
    const test = await folderInsteadOfFile();
    await test.git('switch', '--quiet', '-c', 'folder');
    await test.git('rm', '--quiet', 'data');
    await test.commitFile('data/inside.txt', 'inside\n');
    await test.git('switch', '--quiet', 'main');
    const before = await test.fingerprint();
    await test.performOk({ type: 'switchBranch', branch: 'folder' });
    const after = await test.fingerprint();
    expect(await test.plan({ type: 'undo' })).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    expect(await test.plan({ type: 'redo' })).toMatchObject({ plan: { risk: 'safe', warnings: [] } });
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
  });

  it('undo leaves a folder alone when the file it would take away is already gone', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'other');
    await test.commitFile('data', 'a file\n');
    await test.git('switch', '--quiet', 'main');
    await test.performOk({ type: 'switchBranch', branch: 'other' });
    await test.remove('data');
    await test.write('data/notes.txt', 'mine\n');
    await test.performOk({ type: 'undo' });
    expect(await test.read('data/notes.txt')).toBe('mine\n');
    expect((await test.service.state()).head.branch).toBe('main');
  });

  it('undo doesn’t delete a file that Git ignores, or one that’s too large, to make a folder', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', 'cache.log\n');
    for (const name of ['cache.log', 'large']) {
      await test.write(`${name}/a.txt`, 'a\n');
      await test.git('add', '--force', name);
    }
    await test.git('commit', '--quiet', '-m', 'Folders');
    await test.write('large/a.txt', 'edited\n');
    await test.write('cache.log/a.txt', 'edited\n');
    await test.performOk({ type: 'discard', paths: ['cache.log/a.txt', 'large/a.txt'] });
    for (const [name, content] of [['cache.log', 'mine\n'], ['large', 'x'.repeat(MAX_FILE_SIZE + 1)]] as const) {
      await test.remove(name);
      await test.write(name, content);
      expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: false, problem: expect.stringContaining(name) });
      expect(await test.read(name)).toBe(content);
      await test.remove(name);
      await test.git('checkout', '--quiet', '--', name);
    }
  });

  it.skipIf(!gitSupports(2, 34))('a merge saves ignored files from a folder that Git only ignores in part', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', '*.log\n');
    await test.git('switch', '--quiet', '-c', 'other');
    await test.commitFile('data', 'a file\n');
    await test.git('switch', '--quiet', 'main');
    await test.write('data/precious.log', 'only here\n');
    const merge = { type: 'merge', source: 'other', strategy: 'auto' } as const;
    expect(await test.plan(merge)).toMatchObject({ plan: { warnings: [expect.stringContaining('data/precious.log')] } });
    await test.performOk(merge);
    expect(await test.read('data')).toBe('a file\n');
    await test.performOk({ type: 'undo' });
    expect(await test.read('data/precious.log')).toBe('only here\n');
  });
});

describe('finding ignored files', () => {
  it('works for thousands of names, even when one belongs to another repository', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', '*.log\n');
    await test.git('update-index', '--add', '--cacheinfo', `160000,${await test.git('rev-parse', 'HEAD')},sub`);
    const paths = Array.from({ length: 9000 }, (_, index) => (index % 3000 === 0 ? `deep/${index}.log` : `deep/${index}.txt`));
    paths.splice(5000, 0, 'sub/inside.log');
    expect(await test.repo.ignoredAmong(paths)).toEqual(['deep/0.log', 'deep/3000.log', 'deep/6000.log']);
  });
});

describe('when a restore point can’t be saved', () => {
  it('an action that worked says that undo doesn’t cover it', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', 'a\n');
    const save = vi.spyOn(RestorePointStore.prototype, 'save').mockRejectedValueOnce(new Error('The disk is full.'));
    const result = await test.performOk({ type: 'commit', message: 'Add a', amend: false, all: true });
    save.mockRestore();
    expect(result).toMatchObject({ undoable: false, message: expect.stringContaining('can’t undo this') });
    expect(await test.git('log', '-1', '--format=%s')).toBe('Add a');
  });
});
