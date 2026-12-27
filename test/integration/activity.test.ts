import { describe, expect, it } from 'vitest';
import { readActivity } from '../../src/core/git/activity';
import { TestRepo } from '../helpers/testRepo';

const everything = { period: 'all', ref: null } as const;
const by = (test: TestRepo, author: string, message: string, path: string) =>
  test.write(path, `${message}\n`).then(async () => {
    await test.git('add', '--all');
    await test.git('commit', '--quiet', `--author=${author}`, '-m', message);
  });

describe('what happened in a project', () => {
  it('counts commits, people and files, leaving merges out', async () => {
    const test = await TestRepo.create();
    await by(test, 'Zed <zed@example.com>', 'one', 'my folder/a “file” ü.txt');
    await test.git('switch', '--quiet', '-c', 'side');
    await by(test, 'Zed <ZED@example.com>', 'two', '-dash.txt');
    await test.git('switch', '--quiet', 'main');
    await by(test, 'Bo <bo@example.com>', 'three\n\nCo-authored-by: Zed <zed@example.com>\nCo-authored-by: Cy <cy@example.com>', 'my folder/a “file” ü.txt');
    await test.git('merge', '--quiet', '--no-ff', '--no-edit', 'side');
    const found = await readActivity(test.repo, everything);
    expect(found.commits).toBe(4);
    expect(found.cut).toBe(false);
    expect(found.people.map((person) => [person.name, person.commits])).toEqual([
      ['Bo', 1],
      ['Cy', 1],
      ['Test User', 1],
      ['Zed', 3],
    ]);
    expect(found.files).toEqual([
      { path: 'my folder/a “file” ü.txt', commits: 2 },
      { path: '-dash.txt', commits: 1 },
      { path: 'README.md', commits: 1 },
    ]);
    expect(found.weeks.reduce((sum, week) => sum + week.commits, 0)).toBe(4);
  });

  it('goes by the names in .mailmap, for co-authors too', async () => {
    const test = await TestRepo.create();
    await by(test, 'al <old@example.com>', 'one', 'a');
    await by(test, 'Bo <bo@example.com>', 'two\n\nCo-authored-by: al <old@example.com>', 'b');
    await test.write('.mailmap', 'Alice <alice@example.com> <old@example.com>\n');
    const { people } = await readActivity(test.repo, everything);
    expect(people.find((person) => person.name === 'Alice')).toEqual({ name: 'Alice', email: 'alice@example.com', commits: 2 });
    expect(people.map((person) => person.name)).not.toContain('al');
  });

  it('looks only at the chosen period and branch', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await by(test, 'Bo <bo@example.com>', 'new', 'b');
    await test.git('switch', '--quiet', 'main');
    expect((await readActivity(test.repo, { period: 'all', ref: 'refs/heads/side' })).commits).toBe(2);
    expect((await readActivity(test.repo, everything)).commits).toBe(1);
    // Seen from two years later.
    const later = { now: Date.now() + 2 * 365 * 24 * 60 * 60 * 1000 };
    const none = await readActivity(test.repo, { period: 'year', ref: null }, undefined, later);
    expect(none).toMatchObject({ commits: 0, people: [], files: [] });
    expect((await readActivity(test.repo, { period: '30d', ref: null })).commits).toBe(1);
  });

  it('says when it didn’t count everything', async () => {
    const test = await TestRepo.create();
    await by(test, 'Bo <bo@example.com>', 'one', 'a');
    await by(test, 'Bo <bo@example.com>', 'two', 'a');
    expect(await readActivity(test.repo, everything, undefined, { limit: 2 })).toMatchObject({ commits: 2, cut: true });
    expect(await readActivity(test.repo, everything, undefined, { limit: 3 })).toMatchObject({ commits: 3, cut: false });
  });

  it('is nothing without commits, and works on a detached HEAD', async () => {
    const empty = await TestRepo.create({ commit: false });
    expect(await readActivity(empty.repo, everything)).toMatchObject({ commits: 0, weeks: [] });
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '--detach');
    expect((await readActivity(test.repo, everything)).commits).toBe(1);
  });

  it('says when the branch is gone, and stops when it’s no longer wanted', async () => {
    const test = await TestRepo.create();
    await expect(readActivity(test.repo, { period: 'all', ref: 'refs/heads/gone' })).rejects.toThrow('doesn’t exist anymore');
    const stopped = new AbortController();
    stopped.abort();
    await expect(readActivity(test.repo, everything, stopped.signal)).rejects.toThrow('Cancelled.');
  });
});
