import { describe, expect, it } from 'vitest';
import { readEditableCommits } from '../../src/core/git/editableCommits';
import type { OperationRequest } from '../../src/shared/types';
import { combineRequest } from '../../webview/src/lib/history';
import { joinMessages } from '../../webview/src/lib/format';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

type Rebase = Extract<OperationRequest, { type: 'rebase' }>;

/** The request that “Combine into one” puts into the editor for the commits with these subjects. */
async function combining(test: TestRepo, subjects: string[], message?: string): Promise<Rebase> {
  const { commits } = await readEditableCommits(test.repo);
  const chosen = commits.filter((commit) => subjects.includes(commit.subject));
  const line = commits.slice(0, commits.indexOf(chosen.at(-1)!) + 1);
  const [oldest, ...newer] = await Promise.all([...chosen].reverse().map((commit) => test.repo.commit(commit.oid)));
  return { type: 'rebase', ...combineRequest(line, new Set(chosen.map(({ oid }) => oid)), message ?? joinMessages(oldest!, newer)) };
}

const subjects = async (test: TestRepo) => (await test.git('log', '--format=%s', '--reverse')).split('\n');
const message = (test: TestRepo, revision: string) => test.git('log', '-1', '--format=%B', revision);
const filesOf = async (test: TestRepo, revision: string) => (await test.git('show', '--name-only', '--format=', revision)).split('\n').sort();

/** One to Four, each with its own file. */
async function four(test: TestRepo) {
  await test.commitFile('One.txt', 'One\n', 'One\n\nWhy one.');
  for (const name of ['Two', 'Three', 'Four']) await test.commitFile(`${name}.txt`, `${name}\n`, name);
}

describe('combining commits that aren’t next to each other', () => {
  it('has the new message and all changes in one, and the commits in between after it', async () => {
    const test = await TestRepo.create();
    await four(test);
    const request = await combining(test, ['One', 'Three']);
    await roundTrip(test, request);
    expect(await subjects(test)).toEqual(['Initial commit', 'One', 'Two', 'Four']);
    expect(await message(test, 'HEAD~2')).toBe('One\n\nWhy one.\n\n- Three');
    expect(await filesOf(test, 'HEAD~2')).toEqual(['One.txt', 'Three.txt']);
    expect(await filesOf(test, 'HEAD~1')).toEqual(['Two.txt']);
  });

  it('takes uncommitted changes along', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await four(test);
    const before = await test.git('status', '--porcelain', '--untracked-files=all');
    await roundTrip(test, await combining(test, ['One', 'Three']));
    expect(await test.git('status', '--porcelain', '--untracked-files=all')).toBe(before);
    expect(await subjects(test)).toEqual(['Initial commit', 'Change tracked.txt', 'One', 'Two', 'Four']);
  });

  it('includes the first commit of the project', async () => {
    const test = await TestRepo.create();
    await four(test);
    const request = await combining(test, ['Initial commit', 'Two']);
    expect(request.base).toBeNull();
    await roundTrip(test, request);
    expect(await subjects(test)).toEqual(['Initial commit', 'One', 'Three', 'Four']);
    expect(await filesOf(test, 'HEAD~3')).toEqual(['README.md', 'Two.txt']);
  });

  it('warns when they are on a remote', async () => {
    const { local } = await TestRepo.withRemote();
    await four(local);
    await local.git('push', '--quiet');
    const request = await combining(local, ['One', 'Three']);
    expect(await local.plan(request)).toMatchObject({ ok: true, plan: { risk: 'caution', warnings: [expect.stringContaining('already on a remote')] } });
    await roundTrip(local, request);
    expect(await subjects(local)).toEqual(['Initial commit', 'One', 'Two', 'Four']);
  });

  it.each([
    ['neighbours', ['One', 'Two']],
    ['others', ['One', 'Three']],
  ])('still combines %s when the message is put back to the old one', async (_name, chosen) => {
    const test = await TestRepo.create();
    await four(test);
    const request = await combining(test, chosen, 'One\n\nWhy one.');
    await roundTrip(test, request);
    expect(await subjects(test)).toHaveLength(4);
    expect(await message(test, 'HEAD~2')).toBe('One\n\nWhy one.');
    expect(await filesOf(test, 'HEAD~2')).toEqual(['One.txt', `${chosen[1]}.txt`]);
  });

  it('stops at a conflict, and can be finished or given up', async () => {
    const test = await TestRepo.create();
    await test.commitFile('x.txt', '1\n', 'One');
    await test.commitFile('x.txt', '2\n', 'Two');
    await test.commitFile('x.txt', '3\n', 'Three');
    const before = await test.fingerprint();
    const request = await combining(test, ['One', 'Three']);

    expect(await test.perform(request)).toMatchObject({ status: 'conflicts' });
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);

    expect(await test.perform(request)).toMatchObject({ status: 'conflicts' });
    await test.write('x.txt', '3\n');
    await test.git('add', 'x.txt');
    // The commit in between conflicts too, now that it comes last.
    const next = await test.perform({ type: 'continue' });
    expect(next).toMatchObject({ status: 'conflicts' });
    await test.write('x.txt', '2\n');
    await test.git('add', 'x.txt');
    await test.performOk({ type: 'continue' });
    expect(await subjects(test)).toEqual(['Initial commit', 'One', 'Two']);
    const after = await test.fingerprint();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
  });
});
