import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFinishedBranches } from '../../src/core/git/finishedBranches';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const clean = (...branches: string[]) => ({ type: 'deleteBranches' as const, branches });
const update = (branch: string) => ({ type: 'updateBranch' as const, branch });
const link = (branch: string, upstream: string | null) => ({ type: 'setUpstream' as const, branch, upstream });

/** A branch with one commit, from the current one. Ends where it started. */
async function branchWith(test: TestRepo, name: string, file = `${name}.txt`): Promise<string> {
  const start = await test.git('rev-parse', '--abbrev-ref', 'HEAD');
  await test.git('switch', '--quiet', '-c', name);
  const commit = await test.commitFile(file, `${name}\n`, `Work on ${name}`);
  await test.git('switch', '--quiet', start);
  return commit;
}

describe('finding finished branches', () => {
  it('tells merged, new and unfinished ones apart', async () => {
    const test = await TestRepo.create();
    await branchWith(test, 'done');
    await branchWith(test, 'open');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge done', 'done');
    await test.git('branch', 'fresh');
    expect(await readFinishedBranches(test.repo)).toEqual({
      main: 'main',
      branches: [
        { name: 'done', reason: 'merged', date: expect.any(Number), subject: 'Work on done' },
        { name: 'fresh', reason: 'same', date: expect.any(Number), subject: 'Merge done' },
      ],
      others: 1,
    });
  });

  it('never offers the main branch, also while you’re on another one that has it all', async () => {
    const test = await TestRepo.create();
    await branchWith(test, 'topic');
    await test.git('switch', '--quiet', 'topic');
    expect(await readFinishedBranches(test.repo)).toMatchObject({ main: 'main', branches: [], others: 0 });
  });

  it('knows the main branch of the remote, and branches that were deleted there', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.git('branch', 'release');
    await local.git('push', '--quiet', 'origin', 'release');
    await branchWith(local, 'squashed');
    await local.git('push', '--quiet', '--set-upstream', 'origin', 'squashed');
    await branchWith(local, 'on-remote');
    await local.git('push', '--quiet', 'origin', 'on-remote:release');
    await remote.git('branch', '-D', 'squashed');
    await local.git('fetch', '--quiet', '--prune');
    await local.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release');
    // It’s only merged on the remote, because the local copy of the main branch is old.
    expect(await readFinishedBranches(local.repo)).toMatchObject({
      main: 'release',
      branches: [
        { name: 'on-remote', reason: 'same' },
        { name: 'squashed', reason: 'gone' },
      ],
    });
  });

  it('leaves out branches that are open in another folder', async () => {
    const test = await TestRepo.create();
    await branchWith(test, 'elsewhere');
    await test.git('merge', '--quiet', 'elsewhere');
    await test.commitFile('more.txt', '1\n');
    await test.git('worktree', 'add', '--quiet', join(test.root, '..', 'copy'), 'elsewhere');
    expect(await readFinishedBranches(test.repo)).toMatchObject({ branches: [], others: 0 });
  });

  it('works without commits, and without a branch that looks like the main one', async () => {
    const empty = await TestRepo.create({ commit: false });
    expect(await readFinishedBranches(empty.repo)).toMatchObject({ branches: [], others: 0 });
    const test = await TestRepo.create();
    await test.git('branch', '--move', 'work');
    await test.git('tag', 'main');
    await test.git('switch', '--quiet', '--detach');
    expect(await readFinishedBranches(test.repo)).toEqual({ main: null, branches: [], others: 1 });
  });
});

describe('deleting several branches', () => {
  it('can be undone, with their links to the remote', async () => {
    const { local } = await TestRepo.withRemote();
    for (const name of ['one', 'two', 'three/deep']) await branchWith(local, name, 'same.txt');
    await local.git('push', '--quiet', '--set-upstream', 'origin', 'one');
    expect(await local.plan(clean('one'))).toMatchObject({
      plan: { risk: 'safe', warnings: [expect.stringContaining('still on the remote')] },
    });
    expect(await local.plan(clean('one', 'two', 'three/deep'))).toMatchObject({
      plan: { risk: 'danger', commits: { total: 2 }, steps: [{ command: 'git branch --delete --force one two three/deep' }] },
    });
    await roundTrip(local, clean('one', 'two', 'three/deep'));
  });

  it('counts commits that only the chosen branches share', async () => {
    const test = await TestRepo.create();
    await branchWith(test, 'one');
    await test.git('branch', 'twin', 'one');
    expect(await test.plan(clean('one'))).toMatchObject({ plan: { risk: 'safe' } });
    expect(await test.plan(clean('one', 'twin'))).toMatchObject({ plan: { risk: 'danger', commits: { total: 1 } } });
    await test.git('tag', 'keep', 'one');
    expect(await test.plan(clean('one', 'twin'))).toMatchObject({ plan: { risk: 'safe' } });
  });

  it('handles more names than fit in one command', { timeout: 60_000 }, async () => {
    const test = await TestRepo.create();
    const head = await test.git('rev-parse', 'HEAD');
    const names = Array.from({ length: 300 }, (_, index) => `topic/${'long-'.repeat(20)}${index}`);
    await test.runner.run(test.root, ['update-ref', '--stdin'], {
      stdin: names.map((name) => `create refs/heads/${name} ${head}\n`).join(''),
    });
    const planned = await test.plan(clean(...names));
    if (!planned.ok) throw new Error(planned.problem);
    expect(planned.plan.steps.length).toBeGreaterThan(1);
    await test.performOk(clean(...names));
    expect(await test.git('for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe('main');
    await test.performOk({ type: 'undo' });
    expect((await test.git('for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n')).toHaveLength(301);
  });

  it('refuses the current branch, unknown ones and ones in other folders', async () => {
    const test = await TestRepo.create();
    await test.git('branch', 'side');
    expect(await test.plan(clean())).toMatchObject({ ok: false, problem: 'Choose the branches to delete.' });
    expect(await test.plan(clean('side', 'main'))).toMatchObject({ ok: false, problem: 'You’re on “main” right now.' });
    expect(await test.plan(clean('side', 'nope'))).toMatchObject({ ok: false, problem: 'There’s no branch named “nope”.' });
    await test.git('worktree', 'add', '--quiet', join(test.root, '..', 'copy'), 'side');
    expect(await test.plan(clean('side'))).toMatchObject({ ok: false, problem: expect.stringContaining('open in the folder') });
  });
});

describe('updating a branch without switching to it', () => {
  /** A clone on `topic`, where the remote’s main has one more commit than anyone fetched. */
  async function behind() {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.clone(remote);
    const theirs = await other.commitFile('theirs.txt', '1\n', 'Theirs');
    await other.git('push', '--quiet');
    await local.git('switch', '--quiet', '-c', 'topic');
    return { local, other, theirs };
  }

  it('moves it to the newest commits on the remote, and can be undone', async () => {
    const { local, theirs } = await behind();
    await local.write('README.md', 'edited\n');
    const before = await local.fingerprint();
    await local.performOk(update('main'));
    expect(await local.git('rev-parse', 'main', 'origin/main')).toBe(`${theirs}\n${theirs}`);
    expect(await local.read('README.md')).toBe('edited\n');
    expect(await local.read('theirs.txt')).toBeNull();
    await local.performOk({ type: 'undo' });
    expect(await local.fingerprint()).toBe(before);
  });

  it('works for a branch with another name than on the remote, and says so when there’s nothing new', async () => {
    const { local, theirs } = await behind();
    await local.git('branch', '--move', 'main', 'mine');
    await local.git('tag', 'main');
    await local.performOk(update('mine'));
    expect(await local.git('rev-parse', 'mine')).toBe(theirs);
    expect(await local.performOk(update('mine'))).toMatchObject({ message: 'mine has everything from origin/main.', undoable: false });
  });

  it('leaves a branch alone that went another way', async () => {
    const { local, other } = await behind();
    // The remote’s commit gets replaced after this fetch, which nobody here knows yet.
    await local.performOk(update('main'));
    const old = await local.git('rev-parse', 'main');
    await other.git('commit', '--quiet', '--amend', '-m', 'Rewritten');
    await other.git('push', '--quiet', '--force');
    expect(await local.perform(update('main'))).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('can’t just move forward'),
      suggestion: expect.stringContaining('Switch to it'),
    });
    expect(await local.git('rev-parse', 'main')).toBe(old);
    expect(await local.plan(update('main'))).toMatchObject({ ok: false, problem: '“main” has 1 commit of its own.' });
  });

  it('refuses branches it can’t update', async () => {
    const { local } = await behind();
    await local.git('branch', '--track', 'local-only', 'main');
    await local.git('branch', '--no-track', 'alone');
    const problem = async (branch: string) => {
      const planned = await local.plan(update(branch));
      return planned.ok ? null : planned.problem;
    };
    expect(await problem('topic')).toBe('You’re on this branch right now.');
    expect(await problem('nope')).toBe('There’s no branch named “nope”.');
    expect(await problem('alone')).toBe('“alone” isn’t linked to a remote branch.');
    expect(await problem('local-only')).toContain('which isn’t on a remote');
    await local.git('worktree', 'add', '--quiet', join(local.root, '..', 'copy'), 'main');
    expect(await problem('main')).toContain('open in the folder');
  });
});

describe('linking a branch to a remote one', () => {
  it('links, changes and removes the link', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('branch', '--no-track', 'topic');
    await local.git('push', '--quiet', 'origin', 'topic:their-topic');
    // Git would find two things by this short name.
    await local.git('branch', '--no-track', 'origin/their-topic');
    const upstream = async () => (await local.service.state()).refs.find((ref) => ref.kind === 'local' && ref.name === 'topic')?.upstream;
    expect(await local.performOk(link('topic', 'origin/their-topic'))).toMatchObject({ undoable: false });
    expect(await local.git('config', 'branch.topic.merge')).toBe('refs/heads/their-topic');
    await local.git('branch', '-D', 'origin/their-topic');
    expect(await upstream()).toBe('origin/their-topic');
    expect(await local.plan(link('topic', 'origin/their-topic'))).toMatchObject({ ok: false });
    await local.performOk(link('topic', 'origin/main'));
    expect(await upstream()).toBe('origin/main');
    await local.performOk(link('topic', null));
    expect(await upstream()).toBeUndefined();
    expect(await local.plan(link('topic', null))).toMatchObject({ ok: false });
    expect(await local.plan(link('topic', 'origin/nope'))).toMatchObject({ ok: false, problem: 'There’s no remote branch named “origin/nope”.' });
    expect(await local.plan(link('nope', 'origin/main'))).toMatchObject({ ok: false });
  });
});
