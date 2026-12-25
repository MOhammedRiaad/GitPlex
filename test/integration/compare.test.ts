import { describe, expect, it } from 'vitest';
import { readComparison } from '../../src/core/git/compare';
import { roundTrip } from '../helpers/roundTrip';
import { repoWithSubmodule } from '../helpers/special';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';

/** Two branches that went separate ways, with a commit on each side. */
async function twoBranches() {
  const test = await TestRepo.create();
  await test.commitFile('old name.txt', '1\n2\n3\n4\n5\n', 'Base');
  await test.git('switch', '--quiet', '-c', 'topic');
  await test.git('mv', 'old name.txt', 'new [name].txt');
  await test.commitFile('added.txt', 'topic\n', 'Topic');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile('README.md', 'main\n', 'Main');
  return test;
}
const compare = (test: TestRepo, left: string, right: string, whole = false) => readComparison(test.repo, { left, right, whole });

describe('comparing', () => {
  it('lists the commits of each side, and only what the right side changed', async () => {
    const test = await twoBranches();
    const base = await test.git('merge-base', 'main', 'topic');
    const result = await compare(test, 'refs/heads/main', 'refs/heads/topic');
    expect(result).toMatchObject({
      left: { subject: 'Main' },
      right: { subject: 'Topic' },
      related: true,
      from: base,
      onlyLeft: { items: [{ subject: 'Main' }], total: 1 },
      onlyRight: { items: [{ subject: 'Topic' }], total: 1 },
      files: [
        { path: 'added.txt', kind: 'added' },
        { path: 'new [name].txt', origPath: 'old name.txt', kind: 'renamed' },
      ],
    });
  });

  it('can list every difference, in both directions', async () => {
    const test = await twoBranches();
    const paths = async (left: string, right: string) =>
      Object.fromEntries((await compare(test, left, right, true)).files.map((file) => [file.path, file.kind]));
    expect(await paths('main', 'topic')).toEqual({ 'README.md': 'modified', 'added.txt': 'added', 'new [name].txt': 'renamed' });
    expect(await paths('topic', 'main')).toEqual({ 'README.md': 'modified', 'added.txt': 'deleted', 'old name.txt': 'renamed' });
    expect(await compare(test, 'main', 'main')).toMatchObject({ onlyLeft: { total: 0 }, onlyRight: { total: 0 }, files: [] });
  });

  it('works without shared history, and with tags and commit IDs', async () => {
    const test = await TestRepo.create();
    await test.git('tag', '--annotate', '--message', 'One', 'v1');
    await test.git('switch', '--quiet', '--orphan', 'island');
    const oid = await test.commitFile('island.txt', '1\n', 'Island');
    expect(await compare(test, 'refs/tags/v1', oid)).toMatchObject({
      related: false,
      left: { subject: 'Initial commit' },
      files: [
        { path: 'README.md', kind: 'deleted' },
        { path: 'island.txt', kind: 'added' },
      ],
    });
  });

  it('cuts long lists but knows how long they are', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'long');
    const tree = await test.git('rev-parse', 'HEAD^{tree}');
    let commit = await test.git('rev-parse', 'HEAD');
    for (let i = 0; i < 101; i++) commit = await test.git('commit-tree', '-p', commit, '-m', `${i}`, tree);
    const { onlyRight } = await compare(test, 'main', commit);
    expect([onlyRight.items.length, onlyRight.total]).toEqual([100, 101]);
  });

  it('says which one is gone', async () => {
    const test = await TestRepo.create();
    await expect(compare(test, 'main', 'refs/heads/gone')).rejects.toThrow('“gone” doesn’t exist anymore');
    await expect(compare(test, '--all', 'main')).rejects.toThrow('doesn’t exist');
  });
});

describe('getting files from another commit', () => {
  const take = (commit: string, ...paths: string[]) => ({ type: 'takeVersion' as const, commit, paths });

  it('brings back an old version and a file from another branch', async () => {
    const test = await twoBranches();
    const topic = await test.git('rev-parse', 'topic');
    await roundTrip(test, take(topic, 'new [name].txt', 'added.txt'));
    expect(await test.git('status', '--porcelain')).toBe('A  added.txt\nA  "new [name].txt"');
    const first = await test.git('rev-parse', 'HEAD~1');
    await test.write('README.md', 'edited\n');
    expect(await test.plan(take(first, 'README.md'))).toMatchObject({
      plan: { risk: 'caution', warnings: ['This replaces your uncommitted changes in README.md.'] },
    });
    await roundTrip(test, take(first, 'README.md'));
    expect(await test.read('README.md')).toBe('hello\n');
    expect(await test.plan(take(first, 'README.md'))).toMatchObject({ problem: 'You already have that version.' });
  });

  it('replaces only the staged part when just that differs', async () => {
    const test = await twoBranches();
    const head = await test.git('rev-parse', 'HEAD');
    await test.write('README.md', 'staged\n');
    await test.git('add', '--all');
    await test.write('README.md', 'main\n');
    await roundTrip(test, take(head, 'README.md'));
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('warns about new files in the way, and most when undo can’t bring them back', async () => {
    const test = await twoBranches();
    const topic = await test.git('rev-parse', 'topic');
    await test.write('added.txt', 'mine\n');
    expect(await test.plan(take(topic, 'added.txt'))).toMatchObject({ plan: { risk: 'caution' } });
    await roundTrip(test, take(topic, 'added.txt'));
    await test.git('rm', '--quiet', '--force', 'added.txt');
    await test.write('added.txt', 'x'.repeat(MAX_FILE_SIZE + 1));
    expect(await test.plan(take(topic, 'added.txt'))).toMatchObject({
      plan: { risk: 'danger', warnings: [expect.anything(), expect.stringContaining('Undo can’t bring back')] },
    });
  });

  it('refuses files that aren’t there and repositories of their own', async () => {
    const test = await twoBranches();
    const main = await test.git('rev-parse', 'main');
    expect(await test.plan(take(main, 'added.txt'))).toMatchObject({ problem: 'That commit doesn’t have this file.' });
    expect(await test.plan(take('0'.repeat(40), 'added.txt'))).toMatchObject({ problem: 'That commit wasn’t found.' });
    const { test: outer } = await repoWithSubmodule();
    expect(await outer.plan(take(await outer.git('rev-parse', 'HEAD'), 'libs/library'))).toMatchObject({ problem: expect.stringContaining('of its own') });
  });
});
