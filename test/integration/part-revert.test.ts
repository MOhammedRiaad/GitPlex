import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { manyThings, type PickFiles, text } from '../helpers/part';
import { roundTrip } from '../helpers/roundTrip';
import { repoWithSubmodule } from '../helpers/special';
import type { TestRepo } from '../helpers/testRepo';

let test: TestRepo;
let change: string;

const pick = (paths: string[], more: Partial<PickFiles> = {}): PickFiles => ({ type: 'pickFiles', commit: change, paths, reverse: false, as: 'commit', message: 'Some of it', ...more });
const revert = (paths: string[], more: Partial<PickFiles> = {}) => pick(paths, { reverse: true, ...more });
const inCommit = async () => (await test.git('show', '--format=', '--name-status', '--no-renames', 'HEAD')).split('\n').filter(Boolean);
const problem = async (request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};

beforeEach(async () => {
  ({ test, change } = await manyThings());
});

describe('reverting some files of a commit', () => {
  it('takes back only those files', async () => {
    const request = revert(['a.txt', 'new name.txt', 'gone.txt', 'added.txt']);
    expect(await test.plan(request)).toMatchObject({ ok: true, plan: { title: 'Revert some files of a commit', summary: 'Takes back what “Many things” changed in 4 files, and saves that as a new commit. The original stays in the history.' } });
    await roundTrip(test, request);
    expect(await inCommit()).toEqual(['M\ta.txt', 'D\tadded.txt', 'A\tgone.txt', 'D\tnew name.txt', 'A\told name.txt']);
    expect(await test.read('picture.bin')).not.toBe(Buffer.from([0, 1, 2, 255]).toString());
    // This one is by whoever reverts, like Git does it.
    expect(await test.git('log', '-1', '--format=%an')).not.toBe('Ada');
    expect(await problem(revert(['a.txt']))).toBe('The changes in this file are already gone.');
  });

  it('works for a file with newer changes, and for a merge', async () => {
    await test.commitFile('a.txt', text({ 1: 'first', 10: 'ten' }));
    await test.performOk(revert(['a.txt'], { as: 'changes' }));
    expect(await test.read('a.txt')).toBe(text({ 1: 'first' }));
    await test.git('reset', '--quiet', '--hard');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge it', 'side');
    change = await test.git('rev-parse', 'HEAD');
    await test.performOk(revert(['added.txt']));
    expect(await inCommit()).toEqual(['D\tadded.txt']);
  });

  it('works for the first commit of the project', async () => {
    change = await test.git('rev-list', '--max-parents=0', 'HEAD');
    const files = (await test.git('show', '--format=', '--name-only', change)).split('\n').filter(Boolean);
    await test.commitFile('later.txt', 'later\n');
    await test.performOk(revert([files[0]!]));
    expect(await inCommit()).toEqual([`D\t${files[0]!}`]);
    await test.performOk(pick([files[0]!]));
    expect(await inCommit()).toEqual([`A\t${files[0]!}`]);
  });
});

it('leaves repositories inside this one to the whole commit', async () => {
  const { test: repo, library } = await repoWithSubmodule();
  test = repo;
  const [folder] = (await test.git('ls-files', '--stage')).split('\n').filter((line) => line.startsWith('160000')).map((line) => line.split('\t')[1]!);
  await library.commitFile('more.txt', 'more\n');
  await test.git('-C', folder!, 'pull', '--quiet', 'origin', await library.git('branch', '--show-current'));
  await test.write('next.txt', 'next\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Update both');
  change = await test.git('rev-parse', 'HEAD');
  expect(await problem(revert([folder!, 'next.txt']))).toBe(`${folder} is a repository of its own.`);
  await test.performOk(revert(['next.txt']));
});
