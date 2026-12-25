import { describe, expect, it } from 'vitest';
import { parseDeletions, readDeletedFiles } from '../../src/core/git/deletedFiles';
import { TestRepo } from '../helpers/testRepo';
import { roundTrip } from '../helpers/roundTrip';

const find = async (test: TestRepo, query = '') => {
  const { files, more } = await readDeletedFiles(test.repo, query);
  return { names: files.map((file) => file.path), files, more };
};

describe('deleted files', () => {
  it('are listed with the commit that deleted them, newest first', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'a\n');
    await test.commitFile('docs/[b] ü.txt', 'b\n');
    await test.commitFile('docs/c.txt', 'c\n');
    await test.git('rm', '--quiet', 'a.txt');
    await test.git('commit', '--quiet', '-m', 'Remove a');
    const before = await test.git('rev-parse', 'HEAD');
    await test.git('rm', '--quiet', '-r', 'docs');
    await test.git('commit', '--quiet', '-m', 'Remove docs');
    const { names, files, more } = await find(test);
    expect(names).toEqual(['docs/[b] ü.txt', 'docs/c.txt', 'a.txt']);
    expect(files[0]).toMatchObject({ before, commit: { subject: 'Remove docs', oid: await test.git('rev-parse', 'HEAD') } });
    expect(more).toBe(false);
    expect((await find(test, 'DOCS')).names).toEqual(['docs/[b] ü.txt', 'docs/c.txt']);
    expect((await find(test, '[b]')).names).toEqual(['docs/[b] ü.txt']);
    expect((await find(test, 'docs\\c')).names).toEqual(['docs/c.txt']);
    expect((await find(test, 'nothing')).names).toEqual([]);
    expect((await find(test, '*')).names).toEqual([]);
  });

  it('leave out files that moved, that are back, or that another branch deleted', async () => {
    const test = await TestRepo.create();
    await test.commitFile('moved.txt', 'some text that is long enough to be found again\n');
    await test.commitFile('back.txt', '1\n');
    await test.commitFile('kept.txt', '1\n');
    await test.git('mv', 'moved.txt', 'elsewhere.txt');
    await test.git('rm', '--quiet', 'back.txt');
    await test.git('commit', '--quiet', '-m', 'Tidy up');
    expect((await find(test)).names).toEqual(['back.txt']);
    // Looking for one name only shows Git half of the move.
    expect((await find(test, 'moved')).names).toEqual([]);
    await test.commitFile('back.txt', '2\n');
    expect((await find(test)).names).toEqual([]);
    await test.git('switch', '--quiet', '-c', 'other');
    await test.git('rm', '--quiet', 'kept.txt');
    await test.git('commit', '--quiet', '-m', 'Only here');
    expect((await find(test)).names).toEqual(['kept.txt']);
    await test.git('switch', '--quiet', 'main');
    expect((await find(test)).names).toEqual([]);
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'other');
    expect((await find(test)).names).toEqual(['kept.txt']);
    expect((await find(test, 'kept')).names).toEqual(['kept.txt']);
  });

  it('go by the last time a file was deleted, and come back from right before that', async () => {
    const test = await TestRepo.create();
    for (const version of ['first\n', 'second\n']) {
      await test.commitFile('a.txt', version);
      await test.git('rm', '--quiet', 'a.txt');
      await test.git('commit', '--quiet', '-m', `Remove ${version.trim()}`);
    }
    const { files } = await find(test);
    expect(files).toMatchObject([{ path: 'a.txt', commit: { subject: 'Remove second' } }]);
    const request = { type: 'takeVersion' as const, commit: files[0]!.before, paths: ['a.txt'] };
    expect(await test.plan(request)).toMatchObject({
      plan: {
        title: 'Bring back a file',
        summary: expect.stringContaining('Puts back “a.txt” as it was in “Change a.txt”, and stages it.'),
        confirmLabel: 'Bring back',
        files: { heading: 'Files to bring back' },
        risk: 'safe',
      },
    });
    await roundTrip(test, request);
    expect(await test.read('a.txt')).toBe('second\n');
    expect((await find(test)).names).toEqual([]);
  });

  it('say so when a new file took the place', async () => {
    const test = await TestRepo.create();
    const commit = await test.commitFile('a.txt', '1\n');
    await test.git('rm', '--quiet', 'a.txt');
    await test.git('commit', '--quiet', '-m', 'Remove');
    await test.write('a.txt', 'mine\n');
    expect(await test.plan({ type: 'takeVersion', commit, paths: ['a.txt'] })).toMatchObject({
      plan: { title: 'Get another version of a file', risk: 'caution', warnings: ['This replaces your uncommitted changes in a.txt.'] },
    });
  });

  it('are none before the first commit', async () => {
    const test = await TestRepo.create({ commit: false });
    expect(await find(test)).toMatchObject({ names: [], more: false });
  });

  it('aren’t all listed when there are very many', async () => {
    const test = await TestRepo.create();
    for (let i = 0; i < 1005; i++) await test.write(`many/${String(i).padStart(4, '0')}.txt`, `${i}\n`);
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Many');
    await test.git('rm', '--quiet', '-r', 'many');
    await test.git('commit', '--quiet', '-m', 'None');
    const { names, more } = await find(test);
    expect([names.length, more]).toEqual([1000, true]);
    expect(await find(test, '1004')).toMatchObject({ names: ['many/1004.txt'], more: false });
  });
});

describe('reading Git’s answer', () => {
  const [oid, parent] = ['a'.repeat(40), 'b'.repeat(40)];
  const entry = (subject: string, parents: string, ...paths: string[]) =>
    `\u0001${oid}\0${parents}\0Ada\0ada@example.com\x001700000000\0${subject}\0\n${paths.map((path) => `${path}\0`).join('')}`;

  it('copes with empty subjects, and names that look like marks', () => {
    const { commits, files } = parseDeletions(entry('', parent, '\u0001a', 'b\nc') + entry('Two', parent, 'd'));
    expect(commits).toBe(2);
    expect(files.map((file) => [file.path, file.commit.subject])).toEqual([['\u0001a', ''], ['b\nc', ''], ['d', 'Two']]);
    expect(parseDeletions('')).toEqual({ commits: 0, files: [] });
    expect(parseDeletions(entry('No parent', '', 'x')).files).toEqual([]);
  });
});
