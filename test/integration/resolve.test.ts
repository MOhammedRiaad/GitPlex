import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

/** A merge where every kind of conflict happens at once, with awkward file names. */
async function everyConflict() {
  const test = await TestRepo.create();
  for (const name of ['[edit].txt', 'gone here.txt', 'gone there.txt']) await test.write(name, 'base\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Base');
  await test.git('switch', '--quiet', '-c', 'other');
  await test.write('[edit].txt', 'theirs\n');
  await test.write('gone here.txt', 'theirs\n');
  await test.write('new.txt', 'theirs\n');
  await test.remove('gone there.txt');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Theirs');
  await test.git('switch', '--quiet', 'main');
  await test.write('[edit].txt', 'ours\n');
  await test.write('gone there.txt', 'ours\n');
  await test.write('new.txt', 'ours\n');
  // A pattern such as [edit].txt also matches this one, which must stay as it is.
  await test.write('e.txt', 'untouched\n');
  await test.remove('gone here.txt');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Ours');
  await test.perform({ type: 'merge', source: 'other', strategy: 'auto' });
  return test;
}
const PATHS = ['[edit].txt', 'gone here.txt', 'gone there.txt', 'new.txt'];
const contents = (test: TestRepo) => Promise.all([...PATHS, 'e.txt'].map((path) => test.read(path)));

describe('resolving conflicts', () => {
  it('says what happened to each file and names the sides', async () => {
    const test = await everyConflict();
    const { conflicted, sides } = await test.service.state();
    expect(sides).toEqual({ ours: 'main', theirs: 'other' });
    expect(Object.fromEntries(conflicted.map((file) => [file.path, file.conflict]))).toEqual({
      '[edit].txt': 'both-changed',
      'gone here.txt': 'deleted-here',
      'gone there.txt': 'deleted-there',
      'new.txt': 'both-added',
    });
  });

  it.each([
    ['ours', ['ours\n', null, 'ours\n', 'ours\n', 'untouched\n']],
    ['theirs', ['theirs\n', 'theirs\n', null, 'theirs\n', 'untouched\n']],
  ] as const)('takes everything from one side: %s', async (side, expected) => {
    const test = await everyConflict();
    await test.performOk({ type: 'resolve', paths: PATHS, side });
    expect(await contents(test)).toEqual(expected);
    expect((await test.service.state()).conflicted).toEqual([]);
    await test.performOk({ type: 'continue' });
    expect((await test.service.state()).inProgress).toBeNull();
  });

  it('warns before replacing a file you already worked on, and Recover still has it', async () => {
    const test = await everyConflict();
    await test.write('[edit].txt', 'my careful work\n');
    const request: OperationRequest = { type: 'resolve', paths: ['[edit].txt'], side: 'ours' };
    expect(await test.plan(request)).toMatchObject({
      plan: { risk: 'caution', warnings: [expect.stringContaining('[edit].txt')] },
    });
    await test.performOk(request);
    await test.performOk({ type: 'abort' });
    const entry = (await test.service.recovery()).entries.find(({ label }) => label === 'Resolve 1 file')!;
    await test.performOk({ type: 'restoreFiles', entry: entry.id, paths: ['[edit].txt'] });
    expect(await test.read('[edit].txt')).toBe('my careful work\n');
  });
});
