import { describe, expect, it } from 'vitest';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('recovery', () => {
  it('lists what happened, newest first, and marks what was undone', async () => {
    const test = await TestRepo.create();
    const start = await test.git('rev-parse', 'HEAD');
    await test.performOk({ type: 'createBranch', name: 'one', checkout: true });
    await test.performOk({ type: 'createBranch', name: 'two', checkout: true });
    await test.performOk({ type: 'undo' });
    expect((await test.service.recovery()).entries).toMatchObject([
      { label: 'Undo Create branch two', undone: false, branch: 'two' },
      { label: 'Create branch two', undone: true, branch: 'one', commit: start },
      { label: 'Create branch one', undone: false, branch: 'main', commit: start },
    ]);
  });

  it('brings back single files long after later actions', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await test.performOk({ type: 'discard', paths: ['tracked.txt', 'folder/untracked.txt'] });
    await test.performOk({ type: 'commit', message: 'Later', amend: false, all: true });
    const entry = (await test.service.recovery()).entries.find(({ label }) => label.startsWith('Discard'))!;
    expect(await test.service.recoveryFiles(entry.id)).toEqual([
      { path: 'folder/untracked.txt', kind: 'deleted' },
      { path: 'tracked.txt', kind: 'modified' },
    ]);
    await roundTrip(test, { type: 'restoreFiles', entry: entry.id, paths: ['folder/untracked.txt'] });
    expect(await test.read('folder/untracked.txt')).toBe('untracked\n');
    expect(await test.read('tracked.txt')).toBe('one\n');
  });

  it('doesn’t offer files that didn’t exist before', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', 'side\n');
    await test.git('switch', '--quiet', 'main');
    await test.performOk({ type: 'merge', source: 'side', strategy: 'auto' });
    const [entry] = (await test.service.recovery()).entries;
    expect(await test.service.recoveryFiles(entry!.id)).toEqual([]);
    expect(await test.plan({ type: 'restoreFiles', entry: entry!.id, paths: ['side.txt'] })).toMatchObject({ ok: false });
    expect(await test.service.recoveryFiles('000000000000001')).toEqual([]);
    expect(await test.plan({ type: 'restoreFiles', entry: '1', paths: ['side.txt'] })).toMatchObject({ ok: false });
  });

  it('finds commits that no branch holds, and a branch brings them back', async () => {
    const test = await TestRepo.create();
    expect((await test.service.recovery()).lost).toEqual([]);
    await test.commitFile('a.txt', 'a\n', 'Lost A');
    const b = await test.commitFile('b.txt', 'b\n', 'Lost B');
    await test.git('reset', '--quiet', '--hard', 'HEAD~2');
    // A stash is not lost, although Git keeps it in the same log.
    await test.write('README.md', 'stashed\n');
    await test.git('stash', 'push', '--quiet');
    expect((await test.service.recovery()).lost.map(({ subject }) => subject)).toEqual(['Lost B']);
    await test.performOk({ type: 'createBranch', name: 'found', startPoint: b, checkout: false });
    expect((await test.service.recovery()).lost).toEqual([]);
  });

  it('works before the first commit', async () => {
    const test = await TestRepo.create({ commit: false });
    expect(await test.service.recovery()).toEqual({ entries: [], lost: [] });
  });
});
