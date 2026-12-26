import { describe, expect, it } from 'vitest';
import { readRewrite } from '../../src/core/git/rewrite';
import { TestRepo } from '../helpers/testRepo';

describe('a branch that someone else rewrote on the remote', () => {
  const rewritten = async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.commitFile('a', '1\n', 'First');
    await local.commitFile('b', '1\n', 'Second');
    await local.performOk({ type: 'push', force: false });
    const other = await TestRepo.clone(remote);
    await other.git('commit', '--quiet', '--amend', '-m', 'Second, better');
    await other.git('push', '--quiet', '--force');
    return { local, other };
  };

  it('is noticed, and can be taken over', async () => {
    const { local } = await rewritten();
    expect((await local.service.state()).head.dropped).toBeUndefined();
    await local.performOk({ type: 'fetch', prune: false });
    const { head, refs } = await local.service.state();
    expect(head).toMatchObject({ ahead: 1, behind: 1, dropped: 1 });
    expect(head.replaced).toBeUndefined();
    expect(await local.plan({ type: 'pull', strategy: 'merge' })).toMatchObject({
      plan: { risk: 'caution', warnings: ['Someone changed the history of this branch on the remote. Pulling brings back 1 commit from the old version.'] },
    });
    const { pairs } = await readRewrite(local.repo, { left: 'refs/heads/main', right: 'refs/remotes/origin/main' });
    expect(pairs).toMatchObject([{ kind: 'changed', before: { subject: 'Second' }, after: { subject: 'Second, better' }, parts: [{ path: null }] }]);
    const theirs = refs.find(({ name }) => name === 'origin/main')!.oid;
    await local.performOk({ type: 'moveBranch', commit: theirs, keep: 'uncommitted' });
    expect((await local.service.state()).head).toMatchObject({ ahead: 0, behind: 0 });
  });

  it('keeps only your own new commits when they’re replayed', async () => {
    const { local } = await rewritten();
    await local.commitFile('mine', '1\n', 'Mine');
    await local.performOk({ type: 'fetch', prune: false });
    expect((await local.service.state()).head).toMatchObject({ ahead: 2, behind: 1, dropped: 1 });
    expect(await local.plan({ type: 'pull', strategy: 'merge' })).toMatchObject({ plan: { warnings: [expect.stringMatching(/Replaying your commits instead leaves them out\.$/)] } });
    await local.performOk({ type: 'pull', strategy: 'rebase' });
    expect(await local.git('log', '-3', '--format=%s')).toBe('Mine\nSecond, better\nFirst');
  });

  it('isn’t confused with commits that are only new, or with your own changes', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.commitFile('a', '1\n');
    await local.performOk({ type: 'push', force: false });
    const other = await TestRepo.clone(remote);
    await other.commitFile('b', '1\n');
    await other.git('push', '--quiet');
    await local.commitFile('mine', '1\n');
    await local.performOk({ type: 'fetch', prune: false });
    expect((await local.service.state()).head).toMatchObject({ ahead: 1, behind: 1 });
    expect((await local.service.state()).head.dropped).toBeUndefined();
    await local.git('reset', '--quiet', '--hard', 'origin/main');
    await local.git('commit', '--quiet', '--amend', '-m', 'Changed here');
    const { head } = await local.service.state();
    expect(head).toMatchObject({ ahead: 1, behind: 1, replaced: 1 });
    expect(head.dropped).toBeUndefined();
  });
});
