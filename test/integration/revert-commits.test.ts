import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const revert = (...commits: string[]) => ({ type: 'revertCommits' as const, commits });
const subjects = (test: TestRepo, count: number) => test.git('log', '--format=%s', `-${count}`);

describe('reverting several commits', () => {
  it('goes from the newest to the oldest, whatever order they come in', async () => {
    const test = await TestRepo.create();
    const one = await test.commitFile('a.txt', 'one\n', 'One');
    const other = await test.commitFile('b.txt', 'kept\n', 'Kept');
    const two = await test.commitFile('a.txt', 'two\n', 'Two');
    const three = await test.commitFile('a.txt', 'three\n', 'Three');
    expect(await test.plan(revert(one, three, two))).toMatchObject({
      plan: { commits: { total: 3, items: [{ subject: 'Three' }, { subject: 'Two' }, { subject: 'One' }] } },
    });
    await roundTrip(test, revert(one, three, two));
    expect(await subjects(test, 4)).toBe('Revert "One"\nRevert "Two"\nRevert "Three"\nThree');
    expect(await test.read('a.txt')).toBeNull();
    expect(await test.read('b.txt')).toBe('kept\n');
    expect(await test.git('merge-base', other, 'HEAD')).toBe(other);
  });

  it('takes merges and other commits together', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', '1\n', 'Side');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge side', 'side');
    const merge = await test.git('rev-parse', 'HEAD');
    const after = await test.commitFile('after.txt', '1\n', 'After');
    const tree = await test.git('rev-parse', `${merge}~1^{tree}`);
    await test.performOk(revert(after, merge));
    expect(await test.git('rev-parse', 'HEAD^{tree}')).toBe(tree);
  });

  it('leaves out what’s already gone, wherever it is in the series', async () => {
    const test = await TestRepo.create();
    await test.commitFile('x', '1\n', 'One');
    const two = await test.commitFile('x', '2\n', 'Two');
    await test.commitFile('x', '1\n', 'Back');
    const y = await test.commitFile('y', '1\n', 'Y');
    const z = await test.commitFile('z', '1\n', 'Z');
    await test.performOk(revert(z, y, two));
    expect(await subjects(test, 3)).toBe('Revert "Y"\nRevert "Z"\nZ');
    expect((await test.service.state()).inProgress).toBeNull();
    const before = await test.fingerprint();
    expect(await test.performOk(revert(two))).toMatchObject({ message: 'These changes are already gone, so nothing is different.' });
    expect(await test.performOk({ type: 'revert', commit: two })).toMatchObject({ message: 'These changes are already gone, so nothing is different.' });
    expect(await test.fingerprint()).toBe(before);
    // The gone one first, and then two that still count.
    const w = await test.commitFile('w', '1\n', 'W');
    await test.performOk(revert(w, z));
    expect(await subjects(test, 2)).toBe('Revert "W"\nW');
  });

  it('stops at a conflict, goes on, and is one action to undo', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'one\n', 'One');
    const two = await test.commitFile('a.txt', 'two\n', 'Two');
    const b = await test.commitFile('b.txt', 'b\n', 'B');
    await test.commitFile('a.txt', 'three\n', 'Three');
    const before = await test.fingerprint();
    const start = async () => {
      expect(await test.perform(revert(b, two))).toMatchObject({ status: 'conflicts', files: ['a.txt'] });
      expect((await test.service.state()).inProgress).toBe('revert');
    };
    await start();
    await test.performOk({ type: 'resolve', paths: ['a.txt'], side: 'theirs' });
    await test.performOk({ type: 'continue' });
    expect(await test.read('a.txt')).toBe('one\n');
    expect(await test.read('b.txt')).toBeNull();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await start();
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);
    await start();
    await test.performOk({ type: 'skip' });
    expect(await subjects(test, 2)).toBe('Revert "B"\nThree');
  });

  it('goes back to the start when a new file is in the way', async () => {
    const test = await TestRepo.create();
    await test.commitFile('gone.txt', '1\n');
    await test.remove('gone.txt');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Delete');
    const deleted = await test.git('rev-parse', 'HEAD');
    const later = await test.commitFile('later.txt', '1\n', 'Later');
    await test.write('gone.txt', 'mine\n');
    const before = await test.fingerprint();
    expect(await test.perform(revert(later, deleted))).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).inProgress).toBeNull();
  });

  it('keeps an ignored file that a commit had deleted', async () => {
    const test = await TestRepo.create();
    await test.commitFile('local.env', 'shared\n');
    await test.git('rm', '--quiet', '--cached', 'local.env');
    await test.write('.gitignore', 'local.env\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Ignore it');
    const commit = await test.git('rev-parse', 'HEAD');
    await test.write('local.env', 'mine\n');
    expect(await test.plan(revert(commit))).toMatchObject({ plan: { risk: 'caution', warnings: [expect.stringContaining('This replaces local.env')] } });
  });

  it('refuses commits that aren’t here, or no commits', async () => {
    const test = await TestRepo.create();
    const head = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', '-c', 'side');
    const side = await test.commitFile('side.txt', '1\n');
    await test.git('switch', '--quiet', 'main');
    for (const [commits, problem] of [
      [[], 'Choose the commits'],
      [[head, head], 'only be reverted once'],
      [[head, side], 'aren’t part of the current branch'],
      [['0'.repeat(40)], 'aren’t part of the current branch'],
    ] as const) {
      expect(await test.plan(revert(...commits))).toMatchObject({ ok: false, problem: expect.stringContaining(problem) });
    }
  });
});
