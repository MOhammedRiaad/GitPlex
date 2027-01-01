import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readEditableCommits } from '../../src/core/git/editableCommits';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

const read = (test: TestRepo) => readEditableCommits(test.repo);
const subjects = async (test: TestRepo) => (await read(test)).commits.map((commit) => commit.subject);

/** Makes empty commits on the current branch quickly. */
async function many(test: TestRepo, count: number) {
  let parent = await test.git('rev-parse', 'HEAD');
  const tree = await test.git('rev-parse', 'HEAD^{tree}');
  for (let number = 1; number <= count; number++) parent = await test.git('commit-tree', tree, '-p', parent, '-m', `Number ${number}`);
  await test.git('update-ref', 'HEAD', parent);
}

async function shallowClone(source: TestRepo, depth: number) {
  const parent = await temporaryFolder();
  const folder = join(parent, 'shallow');
  await source.runner.run(parent, ['clone', '--quiet', `--depth=${depth}`, pathToFileURL(source.root).href, folder]);
  return TestRepo.at(folder);
}

describe('the commits that can be edited', () => {
  it('goes from the latest one to the first, newest first', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'a', 'Second');
    await test.commitFile('b.txt', 'b', 'Third');
    const answer = await read(test);
    expect(answer.commits.map((commit) => commit.subject)).toEqual(['Third', 'Second', 'Initial commit']);
    expect(answer.commits[0]!.oid).toBe(await test.git('rev-parse', 'HEAD'));
    expect(answer.commits[2]!.parents).toEqual([]);
    expect(answer.stop).toBeNull();
    expect(answer).not.toHaveProperty('merge');
  });

  it('stops before the nearest merge, and has nothing when that’s the latest commit', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', 's', 'Side');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge the side', 'side');
    expect(await read(test)).toEqual({ commits: [], stop: 'merge', merge: 'Merge the side' });
    await test.commitFile('a.txt', 'a', 'After');
    await test.commitFile('b.txt', 'b', 'Later');
    const answer = await read(test);
    expect(answer.commits.map((commit) => commit.subject)).toEqual(['Later', 'After']);
    expect(answer).toMatchObject({ stop: 'merge', merge: 'Merge the side' });
  });

  it('gives at most 100, and says so only when there are more', async () => {
    const test = await TestRepo.create();
    await many(test, 99);
    let answer = await read(test);
    expect([answer.commits.length, answer.stop]).toEqual([100, null]);
    await many(test, 1);
    answer = await read(test);
    expect([answer.commits.length, answer.stop]).toEqual([100, 'limit']);
    expect(answer.commits.at(-1)!.subject).toBe('Number 1');
  });

  it('leaves out the oldest commit of a shallow copy, which only looks like the first one', async () => {
    const source = await TestRepo.create();
    await source.commitFile('a.txt', 'a', 'Second');
    await source.commitFile('b.txt', 'b', 'Third');
    const copy = await shallowClone(source, 2);
    expect(await copy.git('rev-parse', '--is-shallow-repository')).toBe('true');
    expect(await copy.git('log', '--format=%P', '-1', 'HEAD~1')).toBe('');
    const answer = await read(copy);
    expect(answer.commits.map((commit) => commit.subject)).toEqual(['Third']);
    expect(answer.stop).toBe('shallow');
    expect(await read(await shallowClone(source, 1))).toEqual({ commits: [], stop: 'shallow' });

    // The way through the graph, “Edit from here” on that oldest commit, would rebuild with --root.
    const [head, oldest] = [await copy.git('rev-parse', 'HEAD'), await copy.git('rev-parse', 'HEAD~1')];
    const fromOldest = { type: 'rebase' as const, base: null, items: [{ commit: oldest, action: 'pick' as const }, { commit: head, action: 'reword' as const, message: 'x' }] };
    expect(await copy.plan(fromOldest)).toMatchObject({ ok: false, problem: expect.stringContaining('“Second” is the oldest commit in this copy') });
    // Building the newer ones again on top of it is fine.
    await copy.performOk({ type: 'rebase', base: oldest, items: [{ commit: head, action: 'reword', message: 'Better' }] });
    expect(await copy.git('rev-parse', 'HEAD~1')).toBe(oldest);
  });

  it('works without a branch, and before the first commit', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'a', 'Second');
    await test.git('switch', '--quiet', '--detach');
    expect(await subjects(test)).toEqual(['Second', 'Initial commit']);
    expect(await read(await TestRepo.create({ commit: false }))).toEqual({ commits: [], stop: null });
  });

  it('isn’t confused by a branch that’s named like a file', async () => {
    const test = await TestRepo.create();
    await test.commitFile('HEAD.txt', 'a', 'Second');
    await test.git('switch', '--quiet', '-c', 'README.md');
    expect(await subjects(test)).toEqual(['Second', 'Initial commit']);
  });
});
