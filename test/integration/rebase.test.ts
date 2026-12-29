import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { RebaseAction, RebaseItem } from '../../src/shared/types';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const item = (commit: string, action: RebaseAction = 'pick', message?: string): RebaseItem => ({
  commit,
  action,
  ...(message === undefined ? {} : { message }),
});
const history = async (test: TestRepo) => (await test.git('log', '--reverse', '--format=%s')).split('\n');
/** Nothing of ours may stay behind in the Git folder. */
const leftovers = async (test: TestRepo) =>
  (await readdir(test.repo.gitDir)).filter((name) => /^(gitplex|rebase)/.test(name));

/** “Initial commit”, then commits A, B and C that touch different files. */
async function threeCommits() {
  const test = await TestRepo.create();
  const base = await test.git('rev-parse', 'HEAD');
  const oids: string[] = [];
  for (const name of ['A', 'B', 'C']) oids.push(await test.commitFile(`${name}.txt`, `${name}\n`, name));
  const [a, b, c] = oids as [string, string, string];
  return { test, base, a, b, c };
}

describe('editing commits', () => {
  it('moves, renames, combines and removes in one go, and undo is exact', async () => {
    const { test, base, a, b, c } = await threeCommits();
    const d = await test.commitFile('D.txt', 'D\n', 'D');
    const items = [item(b, 'reword', '#12 New name\n\n# Kept, though it starts with a hash'), item(a), item(d, 'fixup'), item(c, 'drop')];
    const planned = await test.plan({ type: 'rebase', base, items });
    expect(planned).toMatchObject({ plan: { risk: 'caution', commits: { items: [{ subject: 'C' }] } } });
    await roundTrip(test, { type: 'rebase', base, items });
    expect(await history(test)).toEqual(['Initial commit', '#12 New name', 'A']);
    expect(await test.git('log', '-1', '--skip=1', '--format=%b')).toBe('# Kept, though it starts with a hash');
    expect(await test.git('show', '--format=', '--name-only', 'HEAD')).toBe('A.txt\nD.txt');
    expect(await test.read('C.txt')).toBeNull();
    expect(await leftovers(test)).toEqual([]);
  });

  it('keeps both messages when squashing, without Git’s own notes', async () => {
    const { test, base, a, b, c } = await threeCommits();
    await test.performOk({ type: 'rebase', base, items: [item(a), item(b, 'squash'), item(c)] });
    expect(await test.git('log', '-1', '--skip=1', '--format=%B')).toBe('A\n\nB');
  });

  it('can reach the very first commit', async () => {
    const { test, base, a, b, c } = await threeCommits();
    await roundTrip(test, { type: 'rebase', base: null, items: [item(base, 'reword', 'Start'), item(a), item(b), item(c)] });
    expect(await history(test)).toEqual(['Start', 'A', 'B', 'C']);
  });
});
