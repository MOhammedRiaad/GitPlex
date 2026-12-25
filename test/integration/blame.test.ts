import { describe, expect, it } from 'vitest';
import type { Blame } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const show = (blame: Blame) => {
  if (blame.status !== 'lines') throw new Error(blame.reason);
  return blame.blocks.map(({ commit, first, lines }) => [commit ? blame.commits[commit]!.subject : null, first, lines.join('|')]);
};
const reason = (blame: Blame) => (blame.status === 'unsupported' ? blame.reason : null);

describe('who changed each line', () => {
  it('includes edits that aren’t committed, and goes back in time', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a b.txt', 'one\ntwo\nthree\n', 'Create');
    const second = await test.commitFile('a b.txt', 'one\nTWO\nthree\n', 'Shout');
    await test.write('a b.txt', 'zero\none\nTWO\nthree\n');
    const blame = await test.service.blame('a b.txt', null);
    expect(show(blame)).toEqual([[null, 1, 'zero'], ['Create', 2, 'one'], ['Shout', 3, 'TWO'], ['Create', 4, 'three']]);
    if (blame.status !== 'lines') return;
    expect(blame.commits[second]).toMatchObject({ author: 'Test User', email: 'test@example.com', oid: second });
    expect(blame.blocks[0]!.previous).toEqual({ commit: second, path: 'a b.txt' });
    expect(blame.blocks[2]).toMatchObject({ original: { path: 'a b.txt', first: 2 } });

    const { previous } = blame.blocks[2]!;
    expect(show(await test.service.blame(previous!.path, previous!.commit))).toEqual([['Create', 1, 'one|two|three']]);
    expect(blame.blocks[1]!.previous).toBeNull();
  });

  it('follows a file with an unusual name that was renamed', async () => {
    const test = await TestRepo.create();
    await test.commitFile('über [1].txt', 'a\nb\nc\nd\n', 'Create');
    await test.git('mv', 'über [1].txt', 'neu.txt');
    await test.git('commit', '--quiet', '-m', 'Rename');
    const last = await test.commitFile('neu.txt', 'a\nb\nc\nD\n', 'Edit');
    const blame = await test.service.blame('neu.txt', last);
    expect(show(blame)).toEqual([['Create', 1, 'a|b|c'], ['Edit', 4, 'D']]);
    expect(blame.status === 'lines' && blame.blocks[0]!.original).toEqual({ path: 'über [1].txt', first: 1 });
  });

  it('says when a line was written, like the graph, even after a rebase rewrote the commit', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', 'x\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '--message', 'Old', '--date', '2020-02-03T04:05:06Z');
    const written = Date.UTC(2020, 1, 3, 4, 5, 6) / 1000;
    const blame = await test.service.blame('a.txt', null);
    expect(blame.status === 'lines' && Object.values(blame.commits)[0]!.date).toBe(written);
    expect((await test.repo.log(1)).commits[0]!.date).toBe(written);
  });

  it('explains when there’s nothing to show', async () => {
    const test = await TestRepo.create();
    await test.write('new.txt', 'x\n');
    await test.commitFile('image.bin', Buffer.from([1, 0, 2, 10, 0]).toString('latin1'));
    await test.commitFile('empty.txt', '');
    await test.commitFile('gone.txt', 'x\n');
    await test.remove('gone.txt');
    await test.commitFile('long.txt', 'x\n'.repeat(20_001));
    expect(reason(await test.service.blame('new.txt', null))).toContain('isn’t in any commit yet');
    expect(reason(await test.service.blame('image.bin', null))).toContain('isn’t a text file');
    expect(reason(await test.service.blame('empty.txt', null))).toContain('empty');
    expect(reason(await test.service.blame('gone.txt', null))).toContain('isn’t on your disk');
    expect(reason(await test.service.blame('long.txt', null))).toContain('more than 20,000 lines');
    // Few lines, but very long ones, as in a file that a program made.
    await test.commitFile('wide.txt', `${'x'.repeat(1_400_000)}\n`.repeat(20));
    expect(reason(await test.service.blame('wide.txt', null))).toBe('This file is too large to show.');
  });
});

describe('the history of some lines', () => {
  it('leaves out commits that changed other lines, and follows renames', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'one\ntwo\nthree\nfour\n', 'Create');
    await test.commitFile('a.txt', 'one\nTWO\nthree\nfour\n', 'Change two');
    await test.commitFile('a.txt', 'one\nTWO\nthree\nFOUR\n', 'Change four');
    await test.git('mv', 'a.txt', 'b c.txt');
    await test.git('commit', '--quiet', '-m', 'Rename');
    const commit = await test.commitFile('b c.txt', 'one\nTWO!\nthree\nFOUR\n', 'Change two again');
    const page = await test.service.lineHistory({ path: 'b c.txt', commit, from: 2, to: 2 }, 10);
    expect(page.commits.map(({ subject }) => subject)).toEqual(['Change two again', 'Change two', 'Create']);
    expect(page.hasMore).toBe(false);
    expect(await test.service.lineHistory({ path: 'b c.txt', commit, from: 2, to: 2 }, 1)).toMatchObject({
      commits: [{ subject: 'Change two again' }],
      hasMore: true,
    });
  });
});
