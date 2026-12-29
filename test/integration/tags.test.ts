import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const head = (test: TestRepo) => test.git('rev-parse', 'HEAD');

describe('creating tags', () => {
  it('names a commit, and undo and redo work', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.commitFile('a.txt', 'a');
    await roundTrip(test, { type: 'createTag', name: 'v1.0', commit, message: '' });
    expect(await test.git('cat-file', '-t', 'v1.0')).toBe('commit');
    expect(await test.git('rev-parse', 'v1.0')).toBe(commit);
  });

  it('keeps the whole message, even lines that look like comments', async () => {
    const test = await TestRepo.create();
    await roundTrip(test, { type: 'createTag', name: 'v1', commit: await head(test), message: 'First\n\n#12 is fixed' });
    expect(await test.git('tag', '--list', '--format=%(contents)', 'v1')).toContain('#12 is fixed');
  });

  it('works without a message when Git is set to sign every tag', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'tag.gpgSign', 'true');
    await test.performOk({ type: 'createTag', name: 'v1', commit: await head(test), message: '' });
    expect(await test.git('tag')).toBe('v1');
  });

  it('refuses names that don’t work or are taken', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.git('tag', 'v1');
    const problem = async (name: string) => {
      const planned = await test.plan({ type: 'createTag', name, commit, message: '' });
      return planned.ok ? null : planned.problem;
    };
    expect(await problem('v1')).toBe('A tag named “v1” already exists.');
    expect(await problem('my tag')).toBe('Tag names can’t contain spaces. Use a dash instead.');
    expect(await problem('')).toBe('Enter a tag name.');
  });
});

describe('deleting tags', () => {
  it('brings back a tag with a message exactly, even after Git cleaned up', async () => {
    const test = await TestRepo.create();
    // This commit is only on the tag, so nothing else holds on to it either.
    await test.git('switch', '--quiet', '--detach');
    const commit = await test.commitFile('only-here.txt', 'x', 'Only here');
    await test.git('tag', '--annotate', '--message', 'Release notes', 'v1');
    const tag = await test.git('rev-parse', 'refs/tags/v1');
    await test.git('switch', '--quiet', 'main');

    const planned = await test.plan({ type: 'deleteTag', tag: 'v1' });
    expect(planned).toMatchObject({ plan: { risk: 'danger', commits: { total: 1, items: [{ subject: 'Only here' }] } } });
    await test.performOk({ type: 'deleteTag', tag: 'v1' });
    await test.git('reflog', 'expire', '--expire=now', '--all');
    await test.git('gc', '--quiet', '--prune=now');
    await test.performOk({ type: 'undo' });
    expect(await test.git('rev-parse', 'refs/tags/v1')).toBe(tag);
    expect(await test.git('tag', '--list', '--format=%(contents:subject)', 'v1')).toBe('Release notes');
    expect(await test.git('rev-parse', 'v1^{commit}')).toBe(commit);
  });

  it('lets go of tags that no restore point needs', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    const kept = () => test.git('for-each-ref', '--format=%(refname)', 'refs/worktree/gitplex/tags/');
    await test.performOk({ type: 'createTag', name: 'a', commit, message: 'A' });
    const first = await test.git('rev-parse', 'refs/tags/a');
    expect(await kept()).toContain(first);
    await test.service.points.remove((await test.service.points.list()).map((point) => point.id));
    await test.performOk({ type: 'createTag', name: 'b', commit, message: 'B' });
    expect(await kept()).not.toContain(first);
    expect(await kept()).toContain(await test.git('rev-parse', 'refs/tags/b'));
  });

  it('never takes the text of a tag for a restore point', async () => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'createBranch', name: 'x', checkout: false });
    const [point] = await test.service.points.list();
    const { id: _id, commit: _commit, ...metadata } = point!;
    const message = JSON.stringify({ ...metadata, label: 'Made up by someone else' });
    await test.performOk({ type: 'createTag', name: 'trap', commit: await head(test), message });
    await test.performOk({ type: 'deleteTag', tag: 'trap' });
    const labels = (await test.service.points.list()).map((item) => item.label);
    expect(labels).toHaveLength(3);
    expect(labels).not.toContain('Made up by someone else');
  });

  it('says when the commit is safe', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    expect(await test.plan({ type: 'deleteTag', tag: 'v1' })).toMatchObject({ plan: { risk: 'safe' } });
    await roundTrip(test, { type: 'deleteTag', tag: 'v1' });
  });
});

describe('tags on the remote', () => {
  it('get pushed one by one, and deleted there too', async () => {
    const { local, remote } = await TestRepo.withRemote();
    const commit = await head(local);
    for (const name of ['v1', 'v2']) await local.performOk({ type: 'createTag', name, commit, message: '' });
    // A branch with the same name must not get in the way.
    await local.git('branch', 'v1');
    await local.performOk({ type: 'pushTag', tag: 'v1' });
    expect(await remote.git('tag')).toBe('v1');
    expect(await remote.git('branch', '--list', 'v1')).toBe('');

    await local.performOk({ type: 'deleteTag', tag: 'v1', onRemote: true });
    expect(await remote.git('tag')).toBe('');
    expect(await local.git('tag')).toBe('v2');
    await local.performOk({ type: 'undo' });
    expect(await local.git('tag')).toBe('v1\nv2');
    expect(await remote.git('tag')).toBe('');
  });

  it('never get replaced', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await remote.git('tag', 'v1', 'main');
    await local.commitFile('a.txt', 'a');
    await local.performOk({ type: 'createTag', name: 'v1', commit: await head(local), message: '' });
    expect(await local.perform({ type: 'pushTag', tag: 'v1' })).toMatchObject({
      status: 'failed',
      message: 'The remote already has a tag with this name, for another commit.',
    });
  });

  it('stay here when the remote can’t be reached', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('tag', 'v1');
    await local.git('remote', 'set-url', 'origin', `${local.root}/nowhere`);
    expect(await local.perform({ type: 'deleteTag', tag: 'v1', onRemote: true })).toMatchObject({ status: 'failed' });
    expect(await local.git('tag')).toBe('v1');
  });

  it('show what a check said when it stops the push', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('tag', 'v1');
    await local.performOk({ type: 'addHook', name: 'pre-push', command: 'echo not on Fridays; exit 1' });
    expect(await local.perform({ type: 'pushTag', tag: 'v1' })).toMatchObject({
      status: 'failed',
      message: 'A check in this project stopped the push.',
      output: expect.stringContaining('not on Fridays'),
    });
  });
});
