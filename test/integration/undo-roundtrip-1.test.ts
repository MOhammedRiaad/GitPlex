import { describe, it } from 'vitest';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('undo and redo restore everything', () => {
  it('commit, with other changes around', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await roundTrip(test, { type: 'commit', message: 'Work', amend: false, all: false });
  });

  it('amend', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await roundTrip(test, { type: 'commit', message: 'Better', amend: true, all: false });
  });

  it('switching branches, with changes that come along', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('only/on/side.txt', 'x');
    await test.git('switch', '--quiet', 'main');
    await test.write('notes.txt', 'mine');
    await roundTrip(test, { type: 'switchBranch', branch: 'side' });
  });

  it('committing without a branch', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '--detach');
    await test.write('a.txt', 'a');
    await roundTrip(test, { type: 'commit', message: 'Loose', amend: false, all: true });
  });

  it('reverting', async () => {
    const test = await TestRepo.create();
    const oid = await test.commitFile('README.md', 'changed\n');
    await roundTrip(test, { type: 'revert', commit: oid });
  });

  it('files with Windows line endings', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'core.autocrlf', 'true');
    await test.commitFile('win.txt', 'one\r\ntwo\r\n');
    await test.write('win.txt', 'one\r\nchanged\r\n');
    await roundTrip(test, { type: 'discard', paths: ['win.txt'] });
  });
});
