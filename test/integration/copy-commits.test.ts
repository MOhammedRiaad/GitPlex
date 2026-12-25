import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const copy = (...commits: string[]) => ({ type: 'copyCommits' as const, commits });
const subjects = (test: TestRepo, count: number) => test.git('log', '--format=%s', `-${count}`);

/** Commits on `side`, one for each file, and the test back on main. */
async function onSide(test: TestRepo, ...changes: [path: string, content: string][]): Promise<string[]> {
  const commits: string[] = [];
  await test.git('switch', '--quiet', '-c', 'side');
  for (const [path, content] of changes) commits.push(await test.commitFile(path, content, `${path} ${content.trim()}`));
  await test.git('switch', '--quiet', 'main');
  return commits;
}

describe('copying several commits', () => {
  it('keeps their order, and can be undone as one action', async () => {
    const test = await TestRepo.create();
    const [one, two, three] = (await onSide(test, ['a.txt', '1\n'], ['b.txt', '1\n'], ['a.txt', '2\n'])) as [string, string, string];
    await test.commitFile('own.txt', '1\n', 'Own');
    await test.write('README.md', 'edited\n');
    expect(await test.plan(copy(one, three))).toMatchObject({
      plan: { risk: 'safe', commits: { total: 2, items: [{ oid: one }, { oid: three }] } },
    });
    expect(await test.performOk(copy(one, three))).toMatchObject({ message: 'Copied 2 commits.', undoable: true });
    expect(await subjects(test, 3)).toBe('a.txt 2\na.txt 1\nOwn');
    expect(await test.read('b.txt')).toBeNull();
    await test.performOk({ type: 'undo' });
    expect(await subjects(test, 1)).toBe('Own');
    // The order of the choice doesn’t matter.
    await roundTrip(test, copy(two, one));
    expect(await subjects(test, 3)).toBe('b.txt 1\na.txt 1\nOwn');
  });

  it('goes by which commit builds on which, not by dates', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    const commits: string[] = [];
    for (const [content, year] of [['1', '2020'], ['2', '2010'], ['3', '2015']] as const) {
      await test.write('a.txt', `${content}\n`);
      await test.git('add', 'a.txt');
      await test.runner.run(test.root, ['commit', '--quiet', '-m', content], { env: { GIT_COMMITTER_DATE: `${year}-01-01T00:00:00Z` } });
      commits.push(await test.git('rev-parse', 'HEAD'));
    }
    await test.git('switch', '--quiet', 'main');
    await test.performOk(copy(commits[2]!, commits[0]!, commits[1]!));
    expect(await subjects(test, 3)).toBe('3\n2\n1');
  });

  it('leaves out commits whose changes are already there', async () => {
    const test = await TestRepo.create();
    const commits = await onSide(test, ['a.txt', '1\n'], ['b.txt', '1\n'], ['c.txt', '1\n']);
    await test.commitFile('b.txt', '1\n', 'The same here');
    await test.performOk(copy(...commits));
    expect(await subjects(test, 3)).toBe('c.txt 1\na.txt 1\nThe same here');
    expect((await test.service.state()).inProgress).toBeNull();
    const all = await test.perform(copy(commits[1]!));
    expect(all).toMatchObject({ status: 'done', undoable: false, message: expect.stringContaining('already have these changes') });
  });

  it('stops at a conflict, carries on, and undoes everything', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'base\n');
    const commits = await onSide(test, ['new.txt', '1\n'], ['a.txt', 'theirs\n'], ['same.txt', '1\n'], ['last.txt', '1\n']);
    await test.commitFile('a.txt', 'ours\n');
    await test.commitFile('same.txt', '1\n');
    const before = await test.fingerprint();
    expect(await test.perform(copy(...commits))).toMatchObject({ status: 'conflicts', files: ['a.txt'] });
    expect((await test.service.state()).inProgress).toBe('cherry-pick');
    await test.performOk({ type: 'resolve', paths: ['a.txt'], side: 'theirs' });
    await test.performOk({ type: 'continue' });
    expect(await subjects(test, 3)).toBe('last.txt 1\na.txt theirs\nnew.txt 1');
    expect((await test.service.state()).inProgress).toBeNull();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('can be aborted, or carry on without the commit that conflicts', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'base\n');
    const commits = await onSide(test, ['new.txt', '1\n'], ['a.txt', 'theirs\n'], ['last.txt', '1\n']);
    const head = await test.commitFile('a.txt', 'ours\n');
    await test.perform(copy(...commits));
    await test.performOk({ type: 'abort' });
    expect(await test.git('rev-parse', 'HEAD')).toBe(head);
    await test.perform(copy(...commits));
    await test.performOk({ type: 'skip' });
    expect(await subjects(test, 2)).toBe('last.txt 1\nnew.txt 1');
  });

  it('changes nothing when a new file is in the way of a later commit', async () => {
    const test = await TestRepo.create();
    const commits = await onSide(test, ['a.txt', '1\n'], ['b.txt', 'theirs\n']);
    await test.write('b.txt', 'mine\n');
    const before = await test.fingerprint();
    expect(await test.perform(copy(...commits))).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).inProgress).toBeNull();
  });

  it('keeps ignored files that it replaces', async () => {
    const test = await TestRepo.create();
    const commits = await onSide(test, ['a.txt', '1\n'], ['local.cfg', 'theirs\n']);
    await test.commitFile('.gitignore', '*.cfg\n');
    await test.write('local.cfg', 'mine\n');
    const planned = await test.plan(copy(...commits));
    expect(planned).toMatchObject({ plan: { warnings: [expect.stringContaining('local.cfg')] } });
    const result = await test.perform(copy(...commits));
    if (result.status === 'done') await test.performOk({ type: 'undo' });
    expect(await test.read('local.cfg')).toBe('mine\n');
  });

  it('refuses merges, commits that are here, unknown ones and none', async () => {
    const test = await TestRepo.create();
    const root = await test.git('rev-parse', 'HEAD');
    const [one] = (await onSide(test, ['a.txt', '1\n'])) as [string];
    await test.git('switch', '--quiet', '-c', 'both');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge side', 'side');
    const merge = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', 'main');
    const problem = async (...commits: string[]) => {
      const planned = await test.plan(copy(...commits));
      return planned.ok ? null : planned.problem;
    };
    expect(await problem()).toBe('Choose the commits to copy.');
    expect(await problem(one, one)).toBe('Each commit can only be copied once.');
    expect(await problem(one, root)).toBe('“main” already has “Initial commit”.');
    expect(await problem(one, merge)).toBe('“Merge side” is a merge.');
    expect(await problem(one, '0'.repeat(40))).toBe('One of these commits wasn’t found.');
  });
});
