import { describe, expect, it } from 'vitest';
import { lineBetween } from '../../webview/src/lib/history';
import { TestRepo } from '../helpers/testRepo';

const subjects = (page: { commits: { subject: string }[] }) => page.commits.map((commit) => commit.subject);

/** main: Initial, Base, Ours, Merge side (with Theirs). Also a branch of its own, and a tag. */
async function project(): Promise<TestRepo> {
  const test = await TestRepo.create();
  await test.commitFile('base.txt', 'base\n', 'Base');
  await test.git('switch', '--quiet', '-c', 'side');
  await test.commitFile('side.txt', 'theirs\n', 'Theirs');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile('ours.txt', 'ours\n', 'Ours');
  await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge side', 'side');
  await test.git('branch', '--quiet', 'lonely', 'HEAD~2');
  await test.git('switch', '--quiet', 'lonely');
  await test.commitFile('lonely.txt', 'x\n', 'Lonely work');
  await test.git('tag', '-a', '-m', 'One', 'v1');
  await test.git('switch', '--quiet', 'main');
  return test;
}

describe('the history of chosen branches', () => {
  it('has only what they reach', async () => {
    const test = await project();
    const all = subjects(await test.repo.log(100));
    expect(all).toContain('Lonely work');
    expect(subjects(await test.repo.log(100, { refs: ['refs/heads/side'] }))).toEqual(['Theirs', 'Base', 'Initial commit']);
    expect(subjects(await test.repo.log(100, { refs: ['refs/heads/main'] }))).not.toContain('Lonely work');
    expect(subjects(await test.repo.log(100, { refs: ['refs/heads/side', 'refs/heads/lonely'] })).sort()).toEqual(['Base', 'Initial commit', 'Lonely work', 'Theirs']);
    expect(subjects(await test.repo.log(100, { refs: ['refs/tags/v1'] }))).toContain('Lonely work');
  });

  it('cuts to the limit and says that there’s more', async () => {
    const test = await project();
    const page = await test.repo.log(2, { refs: ['refs/heads/main'] });
    expect(page).toMatchObject({ hasMore: true });
    expect(page.commits).toHaveLength(2);
  });

  it('leaves out names that are gone, and shows nothing when all are', async () => {
    const test = await project();
    expect(subjects(await test.repo.log(100, { refs: ['refs/heads/gone', 'refs/heads/side'] }))).toEqual(['Theirs', 'Base', 'Initial commit']);
    // Git would show the current branch if it were given nothing.
    expect(await test.repo.log(100, { refs: ['refs/heads/gone'] })).toEqual({ commits: [], hasMore: false });
  });

  // Windows allows no double quotes in the files Git keeps branches in.
  it('reads names with quotes, non-ASCII and leading dashes', async () => {
    const test = await project();
    const names = ["refs/heads/it's", 'refs/heads/ümlaut-ñ', 'refs/heads/-dash'];
    for (const name of names) await test.git('update-ref', name, 'side');
    for (const name of names) expect(subjects(await test.repo.log(100, { refs: [name] })), name).toEqual(['Theirs', 'Base', 'Initial commit']);
  });

  it('takes hundreds of names, which don’t fit on a command line', async () => {
    const test = await project();
    const head = await test.git('rev-parse', 'side');
    const names = Array.from({ length: 400 }, (_, index) => `refs/heads/feature/${'long-name-'.repeat(8)}${index}`);
    await test.runner.run(test.root, ['update-ref', '--stdin'], { stdin: names.map((name) => `create ${name} ${head}\n`).join('') });
    expect(subjects(await test.repo.log(100, { refs: names }))).toEqual(['Theirs', 'Base', 'Initial commit']);
  });

  it('works without a branch and with no commits', async () => {
    const empty = await TestRepo.create({ commit: false });
    expect(await empty.repo.log(10, { refs: ['refs/heads/main'] })).toEqual({ commits: [], hasMore: false });
    const test = await project();
    await test.git('switch', '--quiet', '--detach');
    expect(subjects(await test.repo.log(100, { refs: ['refs/heads/side'] }))[0]).toBe('Theirs');
  });
});

describe('the main line only', () => {
  it('leaves out what came in through merges, and still names every parent', async () => {
    const test = await project();
    const page = await test.repo.log(100, { refs: ['refs/heads/main'], firstParent: true });
    expect(subjects(page)).toEqual(['Merge side', 'Ours', 'Base', 'Initial commit']);
    expect(page.commits[0]!.parents).toHaveLength(2);
    // With all branches, what has a branch of its own is still there.
    expect(subjects(await test.repo.log(100, { firstParent: true }))).toContain('Theirs');
  });

  it('never offers to rewrite across a merge', async () => {
    const test = await project();
    const { commits } = await test.repo.log(100, { refs: ['refs/heads/main'], firstParent: true });
    const head = await test.git('rev-parse', 'HEAD');
    const ours = commits.find(({ subject }) => subject === 'Ours')!.oid;
    expect(lineBetween(commits, head, ours)).toBeNull();
    expect(lineBetween(commits, head, ours, 10, true)!.map(({ subject }) => subject)).toEqual(['Merge side', 'Ours']);
  });

  it('offers nothing when the current branch isn’t shown', async () => {
    const test = await project();
    const { commits } = await test.repo.log(100, { refs: ['refs/heads/side'] });
    const head = await test.git('rev-parse', 'HEAD');
    for (const commit of commits) expect(lineBetween(commits, head, commit.oid)).toBeNull();
  });
});
