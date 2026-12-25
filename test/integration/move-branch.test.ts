import { describe, expect, it } from 'vitest';
import type { KeepChanges } from '../../src/shared/types';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

/** Three commits on main. Returns the ID of the first one. */
async function withHistory() {
  const test = await TestRepo.create();
  const first = await test.git('rev-parse', 'HEAD');
  await test.commitFile('a.txt', 'one\n', 'Second');
  await test.commitFile('a.txt', 'two\n', 'Third');
  return { test, first };
}

describe('moving a branch', () => {
  it.each<[KeepChanges, string, string | null]>([
    ['staged', 'A  a.txt', 'two\n'],
    ['unstaged', '?? a.txt', 'two\n'],
    ['uncommitted', '', null],
    ['nothing', '', null],
  ])('with %s changes ends up as promised, and undo works', async (keep, status, content) => {
    const { test, first } = await withHistory();
    await roundTrip(test, { type: 'moveBranch', commit: first, keep });
    expect(await test.git('rev-parse', 'main')).toBe(first);
    expect(await test.git('status', '--porcelain')).toBe(status);
    expect(await test.read('a.txt')).toBe(content);
  });

  it.each<KeepChanges>(['staged', 'unstaged', 'nothing'])('with uncommitted work can be undone exactly (%s)', async (keep) => {
    const { test, first } = await withHistory();
    await dirty(test);
    await roundTrip(test, { type: 'moveBranch', commit: first, keep });
  });

  it('keeps edits in files that don’t change, and otherwise does nothing', async () => {
    const { test, first } = await withHistory();
    await test.write('README.md', 'edited\n');
    await test.performOk({ type: 'moveBranch', commit: first, keep: 'uncommitted' });
    expect(await test.read('README.md')).toBe('edited\n');
    await test.performOk({ type: 'undo' });

    await test.write('a.txt', 'edited\n');
    const before = await test.fingerprint();
    expect(await test.perform({ type: 'moveBranch', commit: first, keep: 'uncommitted' })).toMatchObject({
      status: 'failed',
      message: 'You have changes that this action would overwrite, so nothing was done.',
    });
    expect(await test.fingerprint()).toBe(before);
  });

  it('warns about commits that are published or that nothing else has', async () => {
    const { local } = await TestRepo.withRemote();
    const first = await local.git('rev-parse', 'HEAD');
    await local.commitFile('a.txt', 'a', 'Pushed');
    await local.git('push', '--quiet');
    const plan = async () => {
      const planned = await local.plan({ type: 'moveBranch', commit: first, keep: 'staged' });
      if (!planned.ok) throw new Error(planned.problem);
      return planned.plan;
    };
    expect(await plan()).toMatchObject({ commits: { total: 1 }, warnings: [expect.stringContaining('already on a remote')] });

    await local.commitFile('b.txt', 'b', 'Mine');
    expect((await plan()).warnings).toEqual([
      expect.stringContaining('already on a remote'),
      expect.stringContaining('No other branch has 1 of these commits.'),
    ]);
    await local.git('branch', 'backup');
    expect((await plan()).warnings).toHaveLength(1);
  });

  it('can follow the remote and drop commits of your own', async () => {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.clone(remote);
    const theirs = await other.commitFile('b.txt', 'b', 'Theirs');
    await other.git('push', '--quiet');
    await local.commitFile('a.txt', 'a', 'Mine');
    await local.performOk({ type: 'fetch', prune: false });
    const planned = await local.plan({ type: 'moveBranch', commit: theirs, keep: 'uncommitted' });
    expect(planned.ok && planned.plan.summary).toContain('1 commit leaves the branch. 1 commit joins it.');
    await local.performOk({ type: 'moveBranch', commit: theirs, keep: 'uncommitted' });
    expect(await local.service.state()).toMatchObject({ head: { ahead: 0, behind: 0 } });
  });

  it('lists work that would be thrown away, and needs a branch', async () => {
    const { test, first } = await withHistory();
    await test.write('a.txt', 'edited\n');
    expect(await test.plan({ type: 'moveBranch', commit: first, keep: 'nothing' })).toMatchObject({
      plan: { risk: 'danger', files: { paths: ['a.txt'] } },
    });
    const head = await test.git('rev-parse', 'HEAD');
    expect(await test.plan({ type: 'moveBranch', commit: head, keep: 'nothing' })).toMatchObject({ ok: false });
    await test.git('switch', '--quiet', '--detach');
    expect(await test.plan({ type: 'moveBranch', commit: first, keep: 'staged' })).toMatchObject({ ok: false });
  });
});
