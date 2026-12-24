import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

/** `local` has one commit of its own and `remote` has another. Optionally they clash. */
async function diverged(options: { clash: boolean }) {
  const { local, remote } = await TestRepo.withRemote();
  const other = await TestRepo.clone(remote);
  await other.commitFile(options.clash ? 'README.md' : 'theirs.txt', 'theirs\n', 'Theirs');
  await other.git('push', '--quiet');
  await local.commitFile(options.clash ? 'README.md' : 'mine.txt', 'mine\n', 'Mine');
  return { local, remote, other };
}

describe('pushing', () => {
  it('publishes a branch, then pushes to it', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.git('switch', '--quiet', '-c', 'topic');
    await local.performOk({ type: 'push', force: false });
    expect((await local.repo.status()).head).toMatchObject({ upstream: 'origin/topic', ahead: 0 });
    const oid = await local.commitFile('a.txt', 'a');
    await local.performOk({ type: 'push', force: false });
    expect(await remote.git('rev-parse', 'topic')).toBe(oid);
  });

  it('explains when the remote moved on without us knowing', async () => {
    const { local } = await diverged({ clash: false });
    expect(await local.perform({ type: 'push', force: false })).toMatchObject({
      status: 'failed',
      message: 'The remote branch has commits you don’t have yet.',
      suggestion: 'Pull first, then push again.',
    });
  });

  it('force pushes over what was shown, but not over anything newer', async () => {
    const { local, remote, other } = await diverged({ clash: false });
    await local.performOk({ type: 'fetch', prune: false });
    const planned = await local.plan({ type: 'push', force: true });
    if (!planned.ok) throw new Error(planned.problem);
    expect(planned.plan.commits?.items[0]?.subject).toBe('Theirs');

    const newer = await other.commitFile('newer.txt', 'x', 'Newer');
    await other.git('push', '--quiet');
    const push = { type: 'push', force: true } as const;
    expect(await local.service.execute(push, planned.plan.fingerprint)).toMatchObject({ status: 'failed' });
    expect(await remote.git('rev-parse', 'main')).toBe(newer);

    // Even a fetch in the background doesn't widen what the user agreed to.
    await local.git('fetch', '--quiet');
    expect(await local.service.execute(push, planned.plan.fingerprint)).toMatchObject({ status: 'changed' });
    await local.performOk(push);
    expect(await remote.git('log', '-1', '--format=%s', 'main')).toBe('Mine');
  });
});

describe('pulling', () => {
  it.each(['merge', 'rebase'] as const)('combines both sides with %s, and undo separates them', async (strategy) => {
    const { local } = await diverged({ clash: false });
    const mine = await local.git('rev-parse', 'HEAD');
    await local.performOk({ type: 'pull', strategy });
    expect(await local.read('theirs.txt')).toBe('theirs\n');
    expect(await local.read('mine.txt')).toBe('mine\n');
    await local.performOk({ type: 'undo' });
    expect(await local.git('rev-parse', 'HEAD')).toBe(mine);
    expect(await local.read('theirs.txt')).toBeNull();
  });

  it('refuses a fast-forward when both sides changed', async () => {
    const { local } = await diverged({ clash: false });
    expect(await local.perform({ type: 'pull', strategy: 'ff-only' })).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('fast-forward isn’t possible'),
    });
  });

  it('undoes a rebase that had conflicts as one action', async () => {
    const { local } = await diverged({ clash: true });
    const mine = await local.git('rev-parse', 'HEAD');
    expect(await local.perform({ type: 'pull', strategy: 'rebase' })).toMatchObject({ status: 'conflicts' });
    expect((await local.service.state()).inProgress).toBe('rebase');
    await local.write('README.md', 'both\n');
    await local.performOk({ type: 'stage', paths: ['README.md'] });
    await local.performOk({ type: 'continue' });
    expect(await local.service.state()).toMatchObject({ inProgress: null, head: { branch: 'main', ahead: 1, behind: 0 } });
    await local.performOk({ type: 'undo' });
    expect(await local.git('rev-parse', 'main')).toBe(mine);
    expect(await local.read('README.md')).toBe('mine\n');
  });
});

describe('branches of a remote', () => {
  it('can be worked on, and undo removes the local copy', async () => {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.clone(remote);
    await other.git('switch', '--quiet', '-c', 'topic');
    await other.commitFile('topic.txt', 'x');
    await other.git('push', '--quiet', '-u', 'origin', 'topic');
    await local.performOk({ type: 'fetch', prune: false });
    const before = await local.fingerprint();
    await local.performOk({ type: 'trackBranch', remoteBranch: 'origin/topic' });
    expect((await local.repo.status()).head).toMatchObject({ branch: 'topic', upstream: 'origin/topic' });
    await local.performOk({ type: 'undo' });
    expect(await local.fingerprint()).toBe(before);
    expect(await local.git('config', '--get-regexp', '^branch\\.topic').catch(() => '')).toBe('');
  });
});
