import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { manyThings, type PickFiles, text } from '../helpers/part';
import { roundTrip } from '../helpers/roundTrip';
import type { TestRepo } from '../helpers/testRepo';

let test: TestRepo;
let change: string;

const pick = (paths: string[], more: Partial<PickFiles> = {}): PickFiles => ({ type: 'pickFiles', commit: change, paths, reverse: false, as: 'commit', message: 'Some of it', ...more });
const inCommit = async () => (await test.git('show', '--format=', '--name-status', '--no-renames', 'HEAD')).split('\n').filter(Boolean);
const problem = async (request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};

beforeEach(async () => {
  ({ test, change } = await manyThings());
});

describe('copying some files of a commit', () => {
  beforeEach(() => test.git('switch', '--quiet', 'main'));

  it('adds a commit with only those files, by the same author', async () => {
    const request = pick(['a.txt', 'new name.txt', 'gone.txt', 'picture.bin']);
    expect(await test.plan(request)).toMatchObject({
      ok: true,
      plan: {
        title: 'Copy some files of a commit',
        risk: 'safe',
        steps: [
          { command: `git diff-tree -p --binary --find-renames ${await test.git('rev-parse', 'main')} ${change} -- a.txt gone.txt 'old name.txt' 'new name.txt' picture.bin` },
          { command: 'git apply --3way --whitespace=nowarn -' },
          { args: ['commit', '--quiet', '--no-verify', '--message', 'Some of it', '--author', 'Ada <ada@example.com>', '--date', '2020-02-03T04:05:06.000Z'] },
        ],
      },
    });
    await roundTrip(test, request);
    expect(await inCommit()).toEqual(['M\ta.txt', 'D\tgone.txt', 'A\tnew name.txt', 'D\told name.txt', 'M\tpicture.bin']);
    expect(await test.git('log', '-1', '--format=%an %ae %ad %s', '--date=iso-strict-local')).toMatch(/^Ada ada@example.com 2020-02-03T.* Some of it$/);
    expect(await test.git('status', '--short')).toBe('');
    expect(await test.read('added.txt')).toBeNull();
    expect(await test.git('diff', change, 'HEAD', '--', 'picture.bin', 'new name.txt')).toBe('');
  });

  it('takes names with signs that mean something to Git as they are', async () => {
    await test.commitFile('dir/b é.txt', 'other\n');
    await test.performOk(pick(['dir/[b] é.txt']));
    expect(await test.read('dir/[b] é.txt')).toBe(text({ 10: 'ten' }));
    expect(await test.read('dir/b é.txt')).toBe('other\n');
  });

  it('can only change the files, next to other staged and edited ones', async () => {
    await test.write('gone.txt', 'edited\n');
    await test.write('mine.txt', 'mine\n');
    await test.git('add', 'mine.txt');
    expect(await roundTripped(pick(['a.txt', 'added.txt'], { as: 'changes', message: '' }))).toBe('Copied the changes in 2 files. They’re staged.');
    expect(await test.git('status', '--short')).toBe('M  a.txt\nA  added.txt\n M gone.txt\nA  mine.txt');
  });

  it('compares with the version of the commit where the file moved on', async () => {
    await test.commitFile('a.txt', text({ 1: 'first', 18: 'late' }));
    await test.performOk(pick(['a.txt']));
    expect(await test.read('a.txt')).toBe(text({ 1: 'first', 10: 'ten', 18: 'late' }));
  });

  it('warns about conflicts, and leaves them to settle', async () => {
    await test.commitFile('a.txt', text({ 10: 'zehn' }));
    const planned = await test.plan(pick(['a.txt', 'added.txt']));
    expect(planned).toMatchObject({
      ok: true,
      needsConfirm: true,
      plan: { risk: 'caution', files: { heading: 'Likely conflicts', paths: ['a.txt'] }, warnings: ['Expect conflicts in 1 file. You’ll choose what to keep. Then commit it yourself.'] },
    });
    expect(planned.ok && planned.plan.steps).toHaveLength(2);
    const before = await test.fingerprint();
    expect(await test.perform(pick(['a.txt', 'added.txt']))).toMatchObject({ status: 'conflicts', files: ['a.txt'] });
    expect((await test.service.state()).conflicted.map(({ path }) => path)).toEqual(['a.txt']);
    await test.performOk({ type: 'resolve', paths: ['a.txt'], side: 'theirs' });
    expect(await test.read('a.txt')).toBe(text({ 10: 'ten' }));
    // Settling it belongs to the same action.
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('says which files are too different, and changes none', async () => {
    await test.commitFile('gone.txt', 'not the same\n');
    const before = await test.fingerprint();
    expect(await test.plan(pick(['a.txt', 'gone.txt']))).toMatchObject({
      ok: false,
      problem: 'gone.txt is too different here from what this commit expects, so Git can’t copy the change.',
      suggestion: 'Leave it out, or copy the whole commit and settle the difference there.',
    });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk(pick(['a.txt']));
  });

  it('leaves out what’s already here', async () => {
    await test.git('rm', '--quiet', 'gone.txt');
    await test.git('commit', '--quiet', '-m', 'Delete it here too');
    expect(await test.plan(pick(['a.txt', 'gone.txt']))).toMatchObject({ ok: true, plan: { warnings: ['gone.txt already is like that, so nothing happens there.'] } });
    await test.performOk(pick(['a.txt', 'gone.txt']));
    expect(await problem(pick(['a.txt', 'gone.txt']))).toBe('You already have the changes in these files.');
    expect(await problem(pick(['a.txt']))).toBe('You already have the changes in this file.');
  });
});

async function roundTripped(request: OperationRequest): Promise<string> {
  const before = await test.fingerprint();
  const { message } = await test.performOk(request);
  const after = await test.fingerprint();
  await test.performOk({ type: 'undo' });
  expect(await test.fingerprint()).toBe(before);
  await test.performOk({ type: 'redo' });
  expect(await test.fingerprint()).toBe(after);
  return message;
}
