import { describe, it } from 'vitest';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('undo and redo restore everything', () => {
  it('commit of everything', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await roundTrip(test, { type: 'commit', message: 'All', amend: false, all: true });
  });

  it('taking back a commit', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'a');
    await roundTrip(test, { type: 'uncommit' });
  });

  it('creating a branch and switching to it', async () => {
    const test = await TestRepo.create();
    await roundTrip(test, { type: 'createBranch', name: 'feature/x', checkout: true });
  });

  it('renaming the current branch', async () => {
    const test = await TestRepo.create();
    await roundTrip(test, { type: 'renameBranch', from: 'main', to: 'trunk' });
  });

  it('a file that became a folder', async () => {
    const test = await TestRepo.create();
    await test.commitFile('thing', 'file');
    await test.git('switch', '--quiet', '-c', 'side');
    await test.git('rm', '--quiet', 'thing');
    await test.commitFile('thing/inner.txt', 'folder');
    await test.git('switch', '--quiet', 'main');
    await roundTrip(test, { type: 'switchBranch', branch: 'side' });
  });
});
