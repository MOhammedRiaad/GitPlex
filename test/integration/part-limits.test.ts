import { utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { manyThings, type PickFiles, text } from '../helpers/part';
import { roundTrip } from '../helpers/roundTrip';
import type { TestRepo } from '../helpers/testRepo';

let test: TestRepo;
let change: string;

const pick = (paths: string[], more: Partial<PickFiles> = {}): PickFiles => ({ type: 'pickFiles', commit: change, paths, reverse: false, as: 'commit', message: 'Some of it', ...more });
const revert = (paths: string[], more: Partial<PickFiles> = {}) => pick(paths, { reverse: true, ...more });
const problem = async (request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};

beforeEach(async () => {
  ({ test, change } = await manyThings());
});

describe('copying some files of a commit', () => {
  beforeEach(() => test.git('switch', '--quiet', 'main'));

  it('says so when the change is already in a file that moved on', async () => {
    const same = await test.commitFile('a.txt', text({ 1: 'first', 10: 'ten' }));
    expect(await test.performOk(pick(['a.txt']))).toMatchObject({ message: 'You already have these changes, so nothing is different.' });
    expect(await test.git('rev-parse', 'HEAD')).toBe(same);
    expect(await test.git('status', '--short')).toBe('');
  });

  it('doesn’t mind files that were only saved again', async () => {
    const old = new Date(Date.now() - 100_000);
    await utimes(join(test.root, 'a.txt'), old, old);
    await test.performOk(pick(['a.txt']));
    expect(await test.read('a.txt')).toBe(text({ 10: 'ten' }));
  });

  it('never replaces files that Git doesn’t track', async () => {
    await test.write('added.txt', 'my own\n');
    expect(await problem(pick(['a.txt', 'added.txt']))).toBe('You already have added.txt, which Git doesn’t track.');
    await test.write('.git/info/exclude', 'added.txt\n');
    expect(await problem(pick(['added.txt']))).toBe('You already have added.txt, which Git doesn’t track.');
    await test.performOk(pick(['a.txt']));
    expect(await test.read('added.txt')).toBe('my own\n');
  });

  it('finds out about files and folders that take each other’s place before it changes anything', async () => {
    await test.git('switch', '--quiet', 'side');
    await test.write('folder/inside.txt', 'inside\n');
    await test.write('thing', 'a file\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'More');
    change = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', 'main');
    await test.write('folder', 'my own\n');
    await test.write('thing/mine.txt', 'my own\n');
    expect(await problem(pick(['folder/inside.txt', 'thing']))).toBe('You already have folder, thing, which Git doesn’t track.');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Track them');
    expect(await problem(pick(['folder/inside.txt', 'thing']))).toMatch(/^folder, thing are too different here/);
  });

  it('can turn a file into a folder and back', async () => {
    await test.commitFile('swap', 'a file\n');
    await test.git('rm', '--quiet', 'swap');
    await test.write('swap/inside.txt', 'inside\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Swap');
    change = await test.git('rev-parse', 'HEAD');
    await roundTrip(test, revert(['swap', 'swap/inside.txt']));
    expect(await test.read('swap')).toBe('a file\n');
    await test.performOk(pick(['swap', 'swap/inside.txt']));
    expect(await test.read('swap/inside.txt')).toBe('inside\n');
  });

  it('refuses what would mix up changes or can’t work', async () => {
    await test.write('a.txt', text({ 1: 'mine' }));
    expect(await problem(pick(['a.txt']))).toBe('You have changes in a.txt that aren’t staged.');
    expect(await problem(pick(['a.txt'], { as: 'changes' }))).toBe('You have changes in a.txt that aren’t staged.');
    await test.git('add', 'a.txt');
    expect(await problem(pick(['picture.bin']))).toBe('You have staged changes, which would get into the new commit too.');
    expect(await problem(pick([], { as: 'changes' }))).toBe('Choose the files to copy.');
    expect(await problem(pick(['nothing.txt'], { as: 'changes' }))).toBe('Some of these files aren’t in this commit.');
    await test.git('reset', '--quiet', '--hard');
    expect(await problem(pick(['a.txt'], { message: ' ' }))).toBe('Write a commit message first.');
    expect(await problem(pick(['a.txt'], { commit: 'f'.repeat(40) }))).toBe('That commit wasn’t found.');
    expect(await problem(revert(['a.txt']))).toBe('That commit isn’t part of the current branch.');
  });

  it('keeps the changes staged when the commit doesn’t work, and says so', async () => {
    await test.git('config', 'commit.gpgsign', 'true');
    await test.git('config', 'gpg.program', join(test.root, 'missing-program'));
    const result = await test.perform(pick(['a.txt']));
    expect(result).toMatchObject({ status: 'failed', message: expect.stringMatching(/The changes are staged, so you can still commit them\.$/) });
    expect(await test.git('status', '--short')).toBe('M  a.txt');
    await test.performOk({ type: 'undo' });
    expect(await test.git('status', '--short')).toBe('');
  });

  it('keeps Windows line endings', async () => {
    await test.git('config', 'core.autocrlf', 'true');
    await test.remove('a.txt');
    await test.git('checkout', '--', 'a.txt');
    expect(await test.read('a.txt')).toContain('line 1\r\n');
    await test.performOk(pick(['a.txt']));
    expect(await test.read('a.txt')).toBe(text({ 10: 'ten' }).replaceAll('\n', '\r\n'));
    expect(await test.git('status', '--short')).toBe('');
  });

  it('isn’t bothered by settings for how changes look', async () => {
    for (const [name, value] of [['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['color.ui', 'always'], ['diff.external', 'false'], ['apply.whitespace', 'error'], ['diff.renames', 'false']] as const) {
      await test.git('config', name, value);
    }
    await test.performOk(pick(['a.txt', 'new name.txt']));
    expect(await test.read('new name.txt')).toBe(text({ 5: 'five', 10: 'ten' }));
  });
});
