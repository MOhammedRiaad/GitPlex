import { describe, expect, it } from 'vitest';
import { previousVersion, readReleaseNotes } from '../../src/core/git/releaseNotes';
import { TestRepo } from '../helpers/testRepo';

const texts = async (test: TestRepo, right: string, left: string | null = null) => {
  const notes = await readReleaseNotes(test.repo, { left, right });
  return { since: notes.since, items: notes.groups.flatMap(({ items }) => items.map(({ text }) => text)) };
};

describe('what’s new in a version', () => {
  it('starts from the version before it, also when a commit has several names', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    await test.commitFile('a', 'a\n', 'Two');
    await test.git('tag', '-a', '-m', 'Two', 'v2');
    await test.git('tag', 'v2-final');
    await test.commitFile('b', 'b\n', 'Three');
    expect(await texts(test, 'refs/tags/v2')).toEqual({ since: 'refs/tags/v1', items: ['Two'] });
    expect(await texts(test, 'main')).toMatchObject({ items: ['Three'] });
    expect(await texts(test, 'main', 'refs/tags/v1')).toEqual({ since: 'refs/tags/v1', items: ['Three', 'Two'] });
    expect(await texts(test, 'refs/tags/v1')).toEqual({ since: null, items: ['Initial commit'] });
    expect(await previousVersion(test.repo, await test.git('rev-parse', 'v1'))).toBeNull();
  });

  it('leaves out merges, and fixes that the older version got as a copy', async () => {
    const test = await TestRepo.create();
    await test.git('branch', 'release');
    const fix = await test.commitFile('fix', 'fix\n', 'Fix it');
    await test.git('switch', '--quiet', '--create', 'work');
    await test.commitFile('new', 'new\n', 'Something new\n\nCo-authored-by: Bo <bo@example.com>');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '--no-edit', 'work');
    await test.git('switch', '--quiet', 'release');
    await test.commitFile('only', 'x\n', 'Only in the old one');
    await test.git('cherry-pick', fix);
    await test.git('tag', 'v1');
    expect(await texts(test, 'main', 'refs/tags/v1')).toEqual({ since: 'refs/tags/v1', items: ['Something new'] });
    expect((await readReleaseNotes(test.repo, { left: 'refs/tags/v1', right: 'main' })).people).toEqual(['Bo', 'Test User']);
    // Git takes real reverts out as well.
    await test.git('switch', '--quiet', 'main');
    await test.git('revert', '--no-edit', 'work');
    expect(await readReleaseNotes(test.repo, { left: 'refs/tags/v1', right: 'main' })).toMatchObject({ groups: [], takenBack: 2, more: false });
  });

  it('says when a version is gone', async () => {
    const test = await TestRepo.create();
    await expect(texts(test, 'refs/tags/none')).rejects.toThrow('doesn’t exist anymore');
    await expect(texts(test, 'main', 'refs/tags/none')).rejects.toThrow('doesn’t exist anymore');
  });
});
