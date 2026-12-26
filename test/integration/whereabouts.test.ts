import { describe, expect, it } from 'vitest';
import { readWhereabouts } from '../../src/core/git/whereabouts';
import { TestRepo } from '../helpers/testRepo';

const where = async (test: TestRepo, revision: string) => {
  const oid = await test.git('rev-parse', revision);
  const { branches, versions, tags } = await readWhereabouts(test.repo, oid);
  return { branches: Object.fromEntries(branches.map(({ name, state }) => [name, state])), versions, tags, raw: branches };
};
const pick = (test: TestRepo, commit: string, ...options: string[]) => test.git('cherry-pick', ...options, commit);
/** A main branch with a base, and `work` with a fix on it. */
const start = async () => {
  const test = await TestRepo.create();
  await test.commitFile('a', Array.from({ length: 30 }, (_, line) => `${line}\n`).join(''), 'Base');
  await test.git('switch', '--quiet', '--create', 'work');
  const fix = await test.commitFile('a', Array.from({ length: 30 }, (_, line) => (line === 15 ? 'fixed\n' : `${line}\n`)).join(''), 'Fix');
  return { test, fix };
};

describe('where a commit is', () => {
  it('says which branches have it, the main one first', async () => {
    const { test, fix } = await start();
    await test.git('branch', 'a-branch', 'main');
    const before = await where(test, fix);
    expect(before.raw.map(({ name, main, current }) => [name, main, current])).toEqual([['main', true, false], ['work', false, true], ['a-branch', false, false]]);
    expect(before).toMatchObject({ branches: { main: 'no', work: 'has', 'a-branch': 'no' }, versions: [], tags: 0 });
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '--no-edit', 'work');
    expect((await where(test, fix)).branches).toEqual({ main: 'has', work: 'has', 'a-branch': 'no' });
    expect((await where(test, 'main')).branches).toEqual({ main: 'has', work: 'no', 'a-branch': 'no' });
  });

  it('finds copies by what they do, even when other lines moved', async () => {
    const { test, fix } = await start();
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('a', `new\nnew\n${(await test.read('a'))!}`, 'Move everything down');
    await pick(test, fix);
    const copy = await test.git('rev-parse', 'HEAD');
    expect((await where(test, fix)).raw[0]).toMatchObject({ name: 'main', state: 'copy', commit: copy });
    // The same is true the other way round.
    expect((await where(test, copy)).branches).toEqual({ main: 'has', work: 'copy' });
  });

  it('doesn’t take a similar commit for a copy', async () => {
    const { test, fix } = await start();
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('a', (await test.read('a'))!.replace('15\n', 'other\n'), 'Fix');
    await test.commitFile('b', 'b\n', 'Fix');
    expect((await where(test, fix)).branches.main).toBe('no');
    // More than the fix isn’t the fix.
    await test.git('reset', '--quiet', '--hard', 'main~2');
    await pick(test, fix, '--no-commit');
    await test.commitFile('b', 'b\n', 'Fix and more');
    expect((await where(test, fix)).branches.main).toBe('no');
  });

  it('tells pictures apart', async () => {
    const test = await TestRepo.create();
    await test.commitFile('picture', Buffer.from([0, 1]), 'Picture');
    await test.git('branch', 'same');
    await test.git('branch', 'different');
    const mine = await test.commitFile('picture', Buffer.from([0, 2]), 'New picture');
    await test.git('switch', '--quiet', 'same');
    await test.commitFile('x', 'x\n');
    await pick(test, mine);
    await test.git('switch', '--quiet', 'different');
    await test.commitFile('picture', Buffer.from([0, 3]), 'New picture');
    expect((await where(test, mine)).branches).toEqual({ main: 'has', same: 'copy', different: 'no' });
  });

  it('believes a copy that names its original, although a conflict changed it', async () => {
    const { test, fix } = await start();
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('a', 'something else\n', `Fix\n\n(cherry picked from commit ${fix})`);
    expect((await where(test, fix)).branches).toEqual({ main: 'copy', work: 'has' });
    expect((await where(test, 'main')).branches).toEqual({ main: 'has', work: 'copy' });
  });

  it('notices when it was taken back, and when that was taken back', async () => {
    const { test, fix } = await start();
    await test.git('branch', 'before');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--ff-only', 'work');
    await test.git('revert', '--no-edit', 'HEAD');
    const revert = await test.git('rev-parse', 'HEAD');
    const undone = await where(test, fix);
    expect(undone.branches).toEqual({ main: 'undone', work: 'has', before: 'has' });
    expect(undone.raw[0]!.commit).toBe(revert);
    await test.git('tag', 'v1');
    await test.git('revert', '--no-edit', 'HEAD');
    await test.git('tag', 'v2');
    expect(await where(test, fix)).toMatchObject({ branches: { main: 'has' }, versions: ['v2'], tags: 2 });
  });

  it('finds a copy that came after it was taken back', async () => {
    const { test, fix } = await start();
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--ff-only', 'work');
    await test.git('revert', '--no-edit', 'HEAD');
    await pick(test, fix);
    expect((await where(test, fix)).branches.main).toBe('copy');
    await test.git('revert', '--no-edit', 'HEAD');
    expect((await where(test, fix)).branches.main).toBe('undone');
  });

  it('names the oldest version by its content, not by when it was tagged', async () => {
    const { test, fix } = await start();
    const at = async (date: string, name: string) => {
      await test.write(name, name);
      await test.git('add', name);
      await test.runner.run(test.root, ['commit', '--quiet', '-m', name], { env: { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } });
    };
    await test.git('tag', 'too-old', 'main');
    await at('2031-01-01T00:00:00Z', 'nine');
    await at('2032-01-01T00:00:00Z', 'ten');
    await test.git('tag', '-a', '-m', 'Ten', 'v10', 'HEAD');
    await test.git('tag', '-a', '-m', 'Nine', 'v9', 'HEAD~1');
    expect(await where(test, fix)).toMatchObject({ versions: ['v9', 'v10'], tags: 3 });
  });

  it('looks at the remote’s main branch too', async () => {
    const { local } = await TestRepo.withRemote();
    const mine = await local.commitFile('a', 'a\n');
    expect((await where(local, mine)).raw).toMatchObject([{ name: 'main', state: 'has', main: true }, { name: 'origin/main', state: 'no', main: true }]);
    await local.git('push', '--quiet');
    expect((await where(local, mine)).branches).toEqual({ main: 'has', 'origin/main': 'has' });
  });

  it('works for the first commit, one without files, special names and a detached HEAD', async () => {
    const test = await TestRepo.create();
    await test.git('commit', '--quiet', '--allow-empty', '-m', 'Nothing');
    await test.git('switch', '--quiet', '--create', 'other', 'HEAD~1');
    await test.git('commit', '--quiet', '--allow-empty', '-m', 'Nothing else');
    expect((await where(test, 'main')).branches).toEqual({ main: 'has', other: 'no' });
    expect((await where(test, 'main~1')).branches).toEqual({ main: 'has', other: 'has' });
    const odd = await test.commitFile('[ü] a.txt', 'x\n');
    await test.git('switch', '--quiet', '--detach', 'main');
    await test.commitFile('between', 'x\n');
    await pick(test, odd);
    await test.git('branch', '--force', 'main');
    expect((await where(test, odd)).branches).toEqual({ main: 'copy', other: 'has' });
    await expect(readWhereabouts(test.repo, 'f'.repeat(40))).rejects.toThrow('doesn’t exist anymore');
  });
});
