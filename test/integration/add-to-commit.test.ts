import { describe, expect, it } from 'vitest';
import { readOlderCommits } from '../../src/core/git/olderCommits';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { gitSupports } from '../helpers/gitVersion';
import { TestRepo } from '../helpers/testRepo';

const LINES = '1\n2\n3\n4\n5\n6\n7\n8\n9\n';

/** Three commits, each for a file of its own. The oldest one is returned first. */
async function threeCommits(test: TestRepo) {
  return [
    await test.commitFile('one.txt', LINES, 'One'),
    await test.commitFile('two.txt', LINES, 'Two'),
    await test.commitFile('three.txt', LINES, 'Three'),
  ] as const;
}
const subjects = (test: TestRepo) => test.git('log', '--format=%s');
const show = (test: TestRepo, version: string) => test.git('show', version);

describe('adding staged changes to an older commit', () => {
  it('puts them in that commit, and undo takes them out again', async () => {
    const test = await TestRepo.create();
    const [, two] = await threeCommits(test);
    await test.write('two.txt', LINES.replace('5', 'five'));
    await test.write('new.txt', 'new\n');
    await test.git('add', '--all');
    const planned = await test.plan({ type: 'addToCommit', commit: two });
    expect(planned).toMatchObject({ plan: { risk: 'caution', warnings: [], files: { paths: ['new.txt', 'two.txt'] } } });
    await roundTrip(test, { type: 'addToCommit', commit: two });
    expect(await subjects(test)).toBe('Three\nTwo\nOne\nInitial commit');
    expect(await show(test, 'HEAD~1:two.txt')).toBe(LINES.replace('5', 'five').trimEnd());
    expect(await test.git('show', '--format=', '--name-only', 'HEAD~1')).toBe('new.txt\ntwo.txt');
    expect(await test.git('show', '--format=', '--name-only', 'HEAD')).toBe('three.txt');
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('works for the very first commit and for the latest one', async () => {
    const test = await TestRepo.create();
    const first = await test.git('rev-parse', 'HEAD');
    await threeCommits(test);
    await test.write('README.md', 'hello again\n');
    await test.git('add', '--all');
    await roundTrip(test, { type: 'addToCommit', commit: first });
    expect(await show(test, 'HEAD~3:README.md')).toBe('hello again');

    await test.write('three.txt', 'more\n');
    await test.git('add', '--all');
    await roundTrip(test, { type: 'addToCommit', commit: await test.git('rev-parse', 'HEAD') });
    expect(await subjects(test)).toBe('Three\nTwo\nOne\nInitial commit');
    expect(await show(test, 'HEAD:three.txt')).toBe('more');
  });

  it('leaves every other change where it was', async () => {
    const test = await TestRepo.create();
    const [one] = await threeCommits(test);
    await dirty(test);
    const status = async () => (await test.git('status', '--porcelain', '--untracked-files=all')).split('\n').map((line) => line.trim());
    await test.git('reset', '--quiet');
    await test.write('one.txt', LINES.replace('1', 'one'));
    await test.git('add', 'one.txt');
    await test.write('one.txt', LINES.replace('1', 'one').replace('9', 'nine'));
    await roundTrip(test, { type: 'addToCommit', commit: one });
    expect(await status()).toEqual(['M one.txt', 'M tracked.txt', '?? folder/untracked.txt', '?? staged.txt']);
    expect(await test.read('one.txt')).toBe(LINES.replace('1', 'one').replace('9', 'nine'));
    expect(await test.git('diff', '--cached', '--name-only')).toBe('');
    expect((await test.service.state()).stashes).toEqual([]);
  });

  it('works without a branch, with messages that start like a comment, and keeps other commits like it', async () => {
    const test = await TestRepo.create();
    const target = await test.commitFile('a.txt', 'a\n', '#12 Fix');
    await test.commitFile('b.txt', 'b\n', 'fixup! #12 Fix');
    await test.commitFile('c.txt', 'c\n', '#12 Fix');
    await test.git('checkout', '--quiet', '--detach');
    await test.write('a.txt', 'better\n');
    await test.git('add', '--all');
    await roundTrip(test, { type: 'addToCommit', commit: target });
    expect(await subjects(test)).toBe('#12 Fix\nfixup! #12 Fix\n#12 Fix\nInitial commit');
    expect(await show(test, 'HEAD~2:a.txt')).toBe('better');
    expect((await test.service.state()).head.branch).toBeNull();
  });

  it('changes nothing when a newer commit has the same lines', async () => {
    const test = await TestRepo.create();
    const [one] = await threeCommits(test);
    const newer = await test.commitFile('one.txt', LINES.replace('5', 'newer'), 'Newer');
    await test.write('one.txt', LINES.replace('5', 'newest'));
    await test.git('add', '--all');
    await test.write('two.txt', 'not staged\n');
    await test.write('new.txt', 'new\n');
    const before = await test.fingerprint();
    expect(await test.perform({ type: 'addToCommit', commit: one })).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('newer commit changed the same lines'),
    });
    expect(await test.fingerprint()).toBe(before);
    const state = await test.service.state();
    expect([state.inProgress, state.stashes, state.undo]).toEqual([null, [], null]);
    expect(await readOlderCommits(test.repo)).toMatchObject({ suggested: newer });
    await roundTrip(test, { type: 'addToCommit', commit: newer });
  });

  it('changes nothing when the commit would be empty, or a check says no', async () => {
    const test = await TestRepo.create();
    await test.commitFile('one.txt', 'before\n', 'Before');
    const [one, , three] = await threeCommits(test);
    await test.write('one.txt', 'before\n');
    await test.git('add', '--all');
    const before = await test.fingerprint();
    expect(await test.perform({ type: 'addToCommit', commit: one })).toMatchObject({ message: expect.stringContaining('would be empty') });
    expect(await test.fingerprint()).toBe(before);

    await test.performOk({ type: 'addHook', name: 'pre-commit', command: 'echo "No tests" && exit 1' });
    for (const commit of [one, three]) {
      expect(await test.perform({ type: 'addToCommit', commit })).toMatchObject({
        message: 'A check in this project stopped the commit.',
        output: expect.stringContaining('No tests'),
      });
      expect(await test.fingerprint()).toBe(before);
    }
  });

  it('warns about pushed commits and names that stay behind', async () => {
    const { local } = await TestRepo.withRemote();
    const [one, two] = await threeCommits(local);
    await local.git('push', '--quiet', 'origin', `${one}:refs/heads/main`);
    await local.git('tag', 'v1', two);
    await local.write('one.txt', 'x\n');
    await local.git('add', '--all');
    expect(await local.plan({ type: 'addToCommit', commit: one })).toMatchObject({
      plan: { warnings: [expect.stringContaining('already on a remote'), '“v1” keeps the old commits.'] },
    });
    expect(await local.plan({ type: 'addToCommit', commit: two })).toMatchObject({ plan: { warnings: ['“v1” keeps the old commits.'] } });
  });

  it('refuses what can’t work', async () => {
    const test = await TestRepo.create();
    const [one] = await threeCommits(test);
    const ask = async (commit: string) => {
      const planned = await test.plan({ type: 'addToCommit', commit });
      return planned.ok ? 'fine' : planned.problem;
    };
    expect(await ask(one)).toBe('Nothing is staged.');
    await test.git('switch', '--quiet', '-c', 'side', one);
    const side = await test.commitFile('side.txt', '1\n');
    await test.git('switch', '--quiet', 'main');
    await test.write('one.txt', 'x\n');
    await test.git('add', '--all');
    expect(await ask('')).toContain('Choose the commit');
    expect(await ask(side)).toContain('isn’t part of the current branch');
    expect(await ask('0'.repeat(40))).toContain('wasn’t found');
    await test.git('commit', '--quiet', '-m', 'X');
    await test.git('merge', '--quiet', '--no-edit', 'side');
    const merge = await test.git('rev-parse', 'HEAD');
    await test.write('one.txt', 'y\n');
    await test.git('add', '--all');
    expect(await ask(one)).toContain('merge between');
    expect(await ask(merge)).toBe('fine');
    await roundTrip(test, { type: 'addToCommit', commit: merge });
    expect((await test.git('log', '-1', '--format=%P')).split(' ')).toHaveLength(2);
  });
});

describe('finding the commit that changes belong to', () => {
  it('suggests the newest one that touched the same lines', async () => {
    const test = await TestRepo.create();
    const [one, two, three] = await threeCommits(test);
    const suggest = async (files: Record<string, string>) => {
      await test.git('reset', '--quiet', '--hard');
      for (const [path, content] of Object.entries(files)) await test.write(path, content);
      await test.git('add', '--all');
      return (await readOlderCommits(test.repo)).suggested;
    };
    const { commits, suggested } = await readOlderCommits(test.repo);
    expect(commits.map((commit) => commit.subject)).toEqual(['Three', 'Two', 'One', 'Initial commit']);
    expect(suggested).toBeNull();
    expect(await suggest({ 'one.txt': LINES.replace('5', 'five') })).toBe(one);
    expect(await suggest({ 'one.txt': 'x\n', 'two.txt': 'x\n' })).toBe(two);
    // Added lines belong to the ones next to them.
    expect(await suggest({ 'three.txt': `${LINES}10\n` })).toBe(three);
    expect(await suggest({ 'new.txt': 'new\n' })).toBeNull();

    await test.git('reset', '--quiet', '--hard');
    await test.git('mv', 'one.txt', 'renamed [1].txt');
    await test.write('renamed [1].txt', LINES.replace('5', 'five'));
    await test.git('add', '--all');
    expect((await readOlderCommits(test.repo)).suggested).toBe(one);
  });

  it('stops at a merge, and has nothing before the first commit', async () => {
    const empty = await TestRepo.create({ commit: false });
    expect(await readOlderCommits(empty.repo)).toEqual({ commits: [], suggested: null, oldestLocal: null });
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', '1\n');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('main.txt', '1\n');
    await test.git('merge', '--quiet', '--no-edit', 'side');
    expect((await readOlderCommits(test.repo)).commits).toHaveLength(1);
    await test.commitFile('after.txt', '1\n', 'After');
    expect((await readOlderCommits(test.repo)).commits.map((commit) => commit.subject)).toEqual(['After']);
  });

  it.runIf(gitSupports(2, 27))('works in a project with only some folders on disk', async () => {
    const test = await TestRepo.create();
    await test.commitFile('hidden/file.txt', 'hidden\n');
    const target = await test.commitFile('shown/file.txt', LINES, 'Shown');
    await test.commitFile('hidden/file.txt', 'more\n');
    await test.performOk({ type: 'showFolders', folders: ['shown'] });
    await test.write('shown/file.txt', 'x\n');
    await test.git('add', 'shown/file.txt');
    await roundTrip(test, { type: 'addToCommit', commit: target });
    expect(await test.read('hidden/file.txt')).toBeNull();
  });
});
