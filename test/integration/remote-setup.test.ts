import { describe, expect, it } from 'vitest';
import { readRemotes } from '../../src/core/git/remotes';
import { TestRepo } from '../helpers/testRepo';

describe('connecting to a remote', () => {
  it('goes from nothing to a published branch', async () => {
    const test = await TestRepo.create();
    const remote = await TestRepo.create({ bare: true });
    expect(await test.plan({ type: 'push', force: false })).toMatchObject({ ok: false, suggestion: expect.stringContaining('Project setup') });
    await test.performOk({ type: 'addRemote', name: 'origin', url: ` ${remote.root} ` });
    expect(await readRemotes(test.repo)).toEqual([{ name: 'origin', url: remote.root, hasPassword: false, pushUrl: null }]);
    await test.performOk({ type: 'push', force: false });
    expect(await remote.git('rev-parse', 'main')).toBe(await test.git('rev-parse', 'HEAD'));
  });

  it('refuses addresses that would run a program', async () => {
    const test = await TestRepo.create();
    for (const url of ['ext::sh -c whoami', '--upload-pack=whoami', '', 'https://a\nb']) {
      expect(await test.plan({ type: 'addRemote', name: 'origin', url })).toMatchObject({ ok: false });
    }
    expect(await test.git('remote')).toBe('');
  });

  it('never shows a saved password', async () => {
    const test = await TestRepo.create();
    const url = 'https://ada:s3cret@example.com/a.git';
    expect(await test.plan({ type: 'addRemote', name: 'origin', url })).toMatchObject({
      plan: { warnings: [expect.stringContaining('password')] },
    });
    await test.performOk({ type: 'addRemote', name: 'origin', url });
    expect(JSON.stringify(await test.service.setup())).not.toContain('s3cret');
    const hidden = 'https://ada:•••@example.com/a.git';
    expect(await readRemotes(test.repo)).toMatchObject([{ url: hidden, hasPassword: true }]);

    // Renaming keeps the address, and a hidden password never gets saved as if it were the real one.
    await test.performOk({ type: 'editRemote', remote: 'origin', name: 'server', url: hidden });
    expect(await test.git('config', 'remote.server.url')).toBe(url);
    const edited = hidden.replace('a.git', 'b.git');
    expect(await test.plan({ type: 'editRemote', remote: 'server', name: 'server', url: edited })).toMatchObject({ ok: false });
  });
});

describe('changing and removing a remote', () => {
  it('renames it and keeps branches linked', async () => {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.create({ bare: true });
    await local.performOk({ type: 'editRemote', remote: 'origin', name: 'team', url: other.root });
    expect((await local.repo.status()).head.upstream).toBe('team/main');
    expect(await readRemotes(local.repo)).toMatchObject([{ name: 'team', url: other.root }]);
    expect(remote.root).not.toBe(other.root);
    expect(await local.plan({ type: 'editRemote', remote: 'team', name: 'team', url: other.root })).toMatchObject({ ok: false });
    expect(await local.plan({ type: 'editRemote', remote: 'origin', name: 'x', url: 'x' })).toMatchObject({ ok: false });
  });

  it('says that pushes go elsewhere', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('remote', 'set-url', '--push', 'origin', 'https://example.com/push.git');
    expect(await readRemotes(local.repo)).toMatchObject([{ pushUrl: 'https://example.com/push.git' }]);
    expect(await local.plan({ type: 'editRemote', remote: 'origin', name: 'origin', url: 'https://example.com/b.git' })).toMatchObject({
      plan: { warnings: [expect.stringContaining('https://example.com/push.git')] },
    });
  });

  it('says what’s only on the remote before forgetting it', async () => {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.clone(remote);
    await other.git('switch', '--quiet', '-c', 'theirs');
    await other.commitFile('b.txt', 'b', 'Theirs');
    await other.git('push', '--quiet', 'origin', 'theirs');
    await local.performOk({ type: 'fetch', prune: false });
    const planned = await local.plan({ type: 'removeRemote', remote: 'origin' });
    expect(planned.ok && planned.plan.warnings).toEqual([
      '“main” won’t be linked to a remote branch anymore.',
      expect.stringContaining('1 commit is only on its branches'),
    ]);
    await local.performOk({ type: 'removeRemote', remote: 'origin' });
    expect(await local.service.state()).toMatchObject({ remotes: [], head: { branch: 'main', upstream: null } });
    expect(await remote.git('branch', '--list', 'theirs')).toContain('theirs');
  });
});

describe('deleting a branch on the remote', () => {
  async function withTopic() {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.clone(remote);
    await other.git('switch', '--quiet', '-c', 'topic');
    await other.commitFile('topic.txt', 't', 'Topic');
    await other.git('push', '--quiet', '--set-upstream', 'origin', 'topic');
    await local.performOk({ type: 'fetch', prune: false });
    return { local, remote, other };
  }

  it('lists commits that exist nowhere else', async () => {
    const { local, remote } = await withTopic();
    // A tag with the same name must survive.
    await remote.git('tag', 'topic', 'main');
    const request = { type: 'deleteRemoteBranch', branch: 'origin/topic' } as const;
    expect(await local.plan(request)).toMatchObject({
      plan: { risk: 'danger', undo: { available: false }, commits: { total: 1, items: [{ subject: 'Topic' }] } },
    });
    await local.performOk(request);
    expect(await remote.git('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main\nrefs/tags/topic');
    expect((await local.service.state()).refs.some((ref) => ref.name === 'origin/topic')).toBe(false);
  });

  it('stops when someone pushed in the meantime', async () => {
    const { local, remote, other } = await withTopic();
    const newer = await other.commitFile('more.txt', 'm', 'More');
    await other.git('push', '--quiet');
    expect(await local.perform({ type: 'deleteRemoteBranch', branch: 'origin/topic' })).toMatchObject({ status: 'failed' });
    expect(await remote.git('rev-parse', 'topic')).toBe(newer);
  });

  it('says when you have the commits too', async () => {
    const { local } = await withTopic();
    await local.performOk({ type: 'createBranch', name: 'mine', startPoint: 'origin/topic', checkout: false });
    const planned = await local.plan({ type: 'deleteRemoteBranch', branch: 'origin/topic' });
    expect(planned.ok && planned.plan.summary).toContain('You still have all of its commits here.');
    expect(planned.ok && planned.plan.commits).toBeUndefined();
    expect(await local.plan({ type: 'deleteRemoteBranch', branch: 'origin/gone' })).toMatchObject({ ok: false });
  });
});

it('pushes a branch named +release, and doesn’t overwrite the one named release', async () => {
  const { local, remote } = await TestRepo.withRemote();
  await local.git('branch', 'release');
  // Somebody else has pushed to it, and this computer doesn’t know.
  const theirs = await remote.git('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Theirs');
  await remote.git('update-ref', 'refs/heads/release', theirs);
  await local.git('switch', '--quiet', '--create', '+release');
  const mine = await local.commitFile('mine.txt', 'mine\n');
  await local.performOk({ type: 'push', force: false });
  expect(await remote.git('rev-parse', 'refs/heads/release')).toBe(theirs);
  expect(await remote.git('rev-parse', 'refs/heads/+release')).toBe(mine);
});
