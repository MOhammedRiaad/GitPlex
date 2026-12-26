import { describe, expect, it } from 'vitest';
import { makeFork, updateFork } from '../helpers/fork';
import { roundTrip } from '../helpers/roundTrip';

describe('updating a fork', () => {
  it('gets what’s new and sends it on, also the first time', async () => {
    const { mine, fork, release, at } = await makeFork();
    const newest = await release('new.txt');
    expect(await mine.performOk(updateFork())).toMatchObject({ message: 'main has everything from upstream/main, and so does origin.', undoable: true });
    expect([await at(mine), await at(fork), await mine.read('new.txt')]).toEqual([newest, newest, 'new.txt\n']);
    // Once more has nothing to do, and that’s fine.
    expect(await mine.performOk(updateFork())).toMatchObject({ undoable: false });
  });

  it('can be undone here', async () => {
    const { mine, release } = await makeFork();
    await release('new.txt');
    await mine.write('open.txt', 'mine\n');
    await roundTrip(mine, updateFork({ push: false }));
  });

  it('updates another branch without touching files', async () => {
    const { mine, fork, release, at } = await makeFork();
    await mine.git('switch', '--quiet', '--create', 'work');
    await mine.write('README.md', 'edited\n');
    const newest = await release('new.txt');
    await mine.performOk(updateFork());
    expect([await at(mine), await at(fork), await mine.read('new.txt'), await mine.read('README.md')]).toEqual([newest, newest, null, 'edited\n']);
  });
});
