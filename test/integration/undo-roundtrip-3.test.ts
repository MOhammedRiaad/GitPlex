import { describe, expect, it } from 'vitest';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('undo and redo restore everything', () => {
  it('the very first commit', async () => {
    const test = await TestRepo.create({ commit: false });
    await test.write('a.txt', 'a');
    await test.git('add', 'a.txt');
    const files = await test.git('status', '--porcelain');
    await test.performOk({ type: 'commit', message: 'First', amend: false, all: false });
    await test.performOk({ type: 'undo' });
    expect(await test.git('status', '--porcelain')).toBe(files);
    expect(await test.repo.resolve('HEAD')).toBeNull();
    await test.performOk({ type: 'redo' });
    expect(await test.git('log', '-1', '--format=%s')).toBe('First');
  });

  it('discarding edits, deletions and new files', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await test.remove('README.md');
    await roundTrip(test, {
      type: 'discard',
      paths: ['tracked.txt', 'staged.txt', 'README.md', 'folder/untracked.txt'],
    });
  });

  it('going to an older commit and back', async () => {
    const test = await TestRepo.create();
    const first = await test.git('rev-parse', 'HEAD');
    await test.commitFile('a.txt', 'a');
    await roundTrip(test, { type: 'checkoutCommit', commit: first });
  });

  it('merging without conflicts', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', 'x');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('main.txt', 'y');
    await roundTrip(test, { type: 'merge', source: 'side', strategy: 'auto' });
  });

  it('merging as one change', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', 'x');
    await test.git('switch', '--quiet', 'main');
    await roundTrip(test, { type: 'merge', source: 'side', strategy: 'squash' });
  });

  it('files with awkward names and binary content', async () => {
    const test = await TestRepo.create();
    await test.write('[a] ünï.txt', 'x');
    await test.write('-dash.bin', Buffer.from([0, 1, 2, 255]));
    await roundTrip(test, { type: 'discard', paths: ['[a] ünï.txt', '-dash.bin'] });
  });
});
