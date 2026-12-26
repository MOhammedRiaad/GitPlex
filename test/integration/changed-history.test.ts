import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const head = async (test: TestRepo) => {
  const { ahead, behind, replaced } = (await test.service.state()).head;
  return { ahead, behind, replaced };
};
const push = { type: 'push', force: false } as const;
const pull = { type: 'pull', strategy: 'merge' } as const;

/** Someone else adds a commit to the remote. */
async function addThere(remote: TestRepo, file: string) {
  const other = await TestRepo.clone(remote);
  await other.commitFile(file, 'theirs');
  await other.git('push', '--quiet');
}

describe('a branch whose history changed after it was pushed', () => {
  it('leads to a force push, which takes the file off the remote too', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.commitFile('secret', '1');
    await local.commitFile('app', '1');
    await local.performOk(push);
    expect(await head(local)).toEqual({ ahead: 0, behind: 0, replaced: undefined });
    await local.performOk({ type: 'removeFromHistory', path: 'secret', ignore: false });
    expect(await head(local)).toEqual({ ahead: 1, behind: 2, replaced: 2 });
    expect(await local.plan(push)).toMatchObject({ ok: false, suggestion: expect.stringContaining('Force push') });
    expect(await local.plan(pull)).toMatchObject({ plan: { risk: 'caution', warnings: [expect.stringContaining('Pulling brings them back')] } });
    await local.performOk({ ...push, force: true });
    expect(await head(local)).toEqual({ ahead: 0, behind: 0, replaced: undefined });
    expect(await remote.git('log', '--branches', '--format=%h', '--', 'secret')).toBe('');
  });

  it('is noticed when the newest commit is gone, and after an undo it’s as before', async () => {
    const { local } = await TestRepo.withRemote();
    await local.commitFile('secret', '1');
    await local.performOk(push);
    await local.performOk({ type: 'removeFromHistory', path: 'secret', ignore: false });
    expect(await head(local)).toEqual({ ahead: 0, behind: 1, replaced: 1 });
    await local.performOk({ type: 'undo' });
    expect(await head(local)).toEqual({ ahead: 0, behind: 0, replaced: undefined });
    await local.performOk({ type: 'redo' });
    expect(await head(local)).toEqual({ ahead: 0, behind: 1, replaced: 1 });
  });

  it('still needs a pull when someone else added commits, with a warning', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.commitFile('a', '1');
    await local.performOk(push);
    await local.write('a', '2');
    await local.git('commit', '--quiet', '--all', '--amend', '-m', 'Changed');
    await addThere(remote, 'b');
    await local.performOk({ type: 'fetch', prune: false });
    expect(await head(local)).toEqual({ ahead: 1, behind: 2, replaced: 1 });
    expect(await local.plan(push)).toMatchObject({ ok: false, suggestion: expect.stringContaining('Pull first') });
    expect(await local.plan(pull)).toMatchObject({ plan: { warnings: expect.arrayContaining([expect.stringContaining('had 1 of the 2 new commits')]) } });
  });

  it('isn’t confused with a pull that was taken back, or commits that are only new', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await addThere(remote, 'b');
    await local.commitFile('mine', '1');
    await local.performOk({ type: 'fetch', prune: false });
    const diverged = { ahead: 1, behind: 1, replaced: undefined };
    expect(await head(local)).toEqual(diverged);
    await local.performOk(pull);
    await local.performOk({ type: 'undo' });
    expect(await head(local)).toEqual(diverged);
    await local.git('merge', '--quiet', '--no-edit', 'origin/main');
    await local.git('reset', '--quiet', '--hard', 'HEAD~1');
    expect(await head(local)).toEqual(diverged);
  });

  it('works without a log of the branch', async () => {
    const { local } = await TestRepo.withRemote();
    await local.commitFile('a', '1');
    await local.performOk(push);
    await local.git('commit', '--quiet', '--amend', '-m', 'Changed');
    expect(await head(local)).toEqual({ ahead: 1, behind: 1, replaced: 1 });
    await local.git('reflog', 'expire', '--expire=now', '--all');
    expect(await head(local)).toEqual({ ahead: 1, behind: 1, replaced: undefined });
  });
});

it('warns when a commit is combined with one that’s already on the remote', async () => {
  const { local } = await TestRepo.withRemote();
  const base = await local.git('rev-parse', 'HEAD');
  const pushed = await local.commitFile('a.txt', 'a\n');
  await local.git('push', '--quiet');
  const mine = await local.commitFile('b.txt', 'b\n');
  const items = (action: 'pick' | 'fixup' | 'reword') => [{ action: 'pick' as const, commit: pushed }, { action, commit: mine, ...(action === 'reword' ? { message: 'New' } : {}) }];
  const warnings = async (action: 'fixup' | 'reword') => {
    const planned = await local.plan({ type: 'rebase', base, items: items(action) });
    return planned.ok ? planned.plan.warnings.join() : planned.problem;
  };
  expect(await warnings('fixup')).toMatch(/already on a remote|force push/);
  expect(await warnings('reword')).not.toMatch(/remote|force push/);
});
