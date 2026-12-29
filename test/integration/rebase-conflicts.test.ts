import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { RebaseAction, RebaseItem } from '../../src/shared/types';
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

describe('a rebase with conflicts', () => {
  /** Swapping these two conflicts, because both change the same line. */
  async function stopped() {
    const test = await TestRepo.create();
    const base = await test.git('rev-parse', 'HEAD');
    const a = await test.commitFile('README.md', 'A\n', 'A');
    const b = await test.commitFile('README.md', 'B\n', 'B');
    const before = await test.fingerprint();
    const items = [item(b, 'reword', 'B first'), item(a)];
    expect(await test.perform({ type: 'rebase', base, items })).toMatchObject({ status: 'conflicts' });
    return { test, before };
  }

  it('says where it is, keeps the new messages, and counts as one action', async () => {
    const { test, before } = await stopped();
    expect((await test.service.state()).sides).toEqual({
      ours: 'the earlier commits',
      theirs: '“B”',
      step: { current: 1, total: 2 },
    });
    await test.performOk({ type: 'resolve', paths: ['README.md'], side: 'theirs' });
    expect(await test.perform({ type: 'continue' })).toMatchObject({ status: 'conflicts' });
    expect((await test.service.state()).sides).toMatchObject({ theirs: '“A”', step: { current: 2, total: 2 } });
    await test.write('README.md', 'both\n');
    await test.performOk({ type: 'stage', paths: ['README.md'] });
    expect((await test.performOk({ type: 'continue' })).undoable).toBe(true);
    expect(await history(test)).toEqual(['Initial commit', 'B first', 'A']);
    expect(await leftovers(test)).toEqual([]);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('can leave out a commit, and undo still goes back to the start', async () => {
    const { test, before } = await stopped();
    await test.perform({ type: 'skip' });
    await test.performOk({ type: 'resolve', paths: ['README.md'], side: 'theirs' }).catch(() => undefined);
    if ((await test.service.state()).inProgress) await test.performOk({ type: 'continue' });
    expect(await history(test)).toEqual(['Initial commit', 'A']);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('can be aborted or undone halfway', async () => {
    const first = await stopped();
    await first.test.performOk({ type: 'abort' });
    expect(await first.test.fingerprint()).toBe(first.before);
    const second = await stopped();
    await second.test.performOk({ type: 'undo' });
    expect(await second.test.fingerprint()).toBe(second.before);
    expect([...(await leftovers(first.test)), ...(await leftovers(second.test))]).toEqual([]);
  });
});
