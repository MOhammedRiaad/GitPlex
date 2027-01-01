import { chmod, readdir } from 'node:fs/promises';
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
  it('refuses when the history or files don’t allow it', async () => {
    const { test, base, a, b, c } = await threeCommits();
    const swapped = [item(b), item(a), item(c)];
    expect(await test.plan({ type: 'rebase', base, items: [item(a), item(c)] })).toMatchObject({ ok: false });
    expect(await test.plan({ type: 'rebase', base: a, items: swapped })).toMatchObject({ ok: false });
    await test.write('README.md', 'edited\n');
    // Without a stop on the way, the changes are put aside. With one, they’d get mixed up.
    expect(await test.plan({ type: 'rebase', base, items: swapped })).toMatchObject({ ok: true, plan: { risk: 'caution' } });
    expect(await test.plan({ type: 'rebase', base, items: [{ ...item(b), action: 'edit' }, item(a), item(c)] })).toMatchObject({
      ok: false,
      suggestion: 'Commit or stash them first. They’d get mixed up with the commit you stop at.',
    });
    await test.git('checkout', '--', 'README.md');
    await test.write('untracked.txt', 'fine\n');
    await test.performOk({ type: 'rebase', base, items: swapped });
    expect(await history(test)).toEqual(['Initial commit', 'B', 'A', 'C']);
  });

  it('warns when the commits are already on a remote, and only then', async () => {
    const { local } = await TestRepo.withRemote();
    const base = await local.git('rev-parse', 'HEAD');
    const a = await local.commitFile('a.txt', 'a\n', 'A');
    await local.git('push', '--quiet');
    const b = await local.commitFile('b.txt', 'b\n', 'B');
    const warnings = async (items: RebaseItem[]) => {
      const planned = await local.plan({ type: 'rebase', base, items });
      return planned.ok && planned.plan.warnings;
    };
    expect(await warnings([item(a), item(b, 'reword', 'New')])).toEqual([]);
    expect(await warnings([item(a, 'reword', 'New'), item(b)])).toEqual([expect.stringContaining('already on a remote')]);
  });

  it('isn’t stopped by the user’s own editor or rebase settings', async () => {
    const { test, base, a, b, c } = await threeCommits();
    await test.git('config', 'sequence.editor', 'false');
    await test.git('config', 'core.editor', 'false');
    await test.git('config', 'rebase.autoSquash', 'true');
    await test.git('config', 'rebase.missingCommitsCheck', 'error');
    await test.performOk({ type: 'rebase', base, items: [item(b), item(a, 'reword', 'Renamed'), item(c, 'drop')] });
    expect(await history(test)).toEqual(['Initial commit', 'B', 'Renamed']);
  });

  it('cleans up when a hook stops it from starting', async () => {
    const { test, base, a, b, c } = await threeCommits();
    await test.write('.git/hooks/pre-rebase', '#!/bin/sh\nexit 1\n');
    await chmod(`${test.repo.gitDir}/hooks/pre-rebase`, 0o755);
    const before = await test.fingerprint();
    expect(await test.perform({ type: 'rebase', base, items: [item(b), item(a), item(c)] })).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
    expect(await leftovers(test)).toEqual([]);
  });
});
