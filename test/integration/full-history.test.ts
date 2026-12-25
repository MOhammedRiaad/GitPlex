import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

/** A copy with only the newest commit of a project that has three, and a second branch. */
async function shallowClone(...options: string[]) {
  const source = await TestRepo.create();
  await source.commitFile('a.txt', '1\n', 'Second');
  await source.git('branch', 'topic');
  await source.git('tag', 'v1');
  await source.commitFile('a.txt', '2\n', 'Third');
  const folder = await temporaryFolder();
  // Git ignores the depth for a plain path.
  await source.runner.run(folder, ['clone', '--quiet', '--depth=1', ...options, pathToFileURL(source.root).href, 'clone']);
  return { source, clone: await TestRepo.at(join(folder, 'clone')) };
}
const get = (branches: boolean) => ({ type: 'getFullHistory' as const, branches });
const count = (test: TestRepo) => test.git('rev-list', '--count', 'HEAD');
const branches = async (test: TestRepo) => (await test.service.state()).refs.filter((ref) => ref.kind === 'remote').map((ref) => ref.name);

describe('a copy without its older commits', () => {
  it('gets them, and the other branches', async () => {
    const { clone } = await shallowClone();
    expect((await clone.service.state()).shallow).toBe(true);
    expect([await count(clone), await branches(clone)]).toEqual(['1', ['origin/main']]);
    await clone.write('a.txt', 'edited\n');
    expect(await clone.plan(get(true))).toMatchObject({
      plan: {
        risk: 'safe',
        undo: { available: false },
        steps: [{ command: "git remote set-branches origin '*'" }, { command: 'git fetch --unshallow origin' }],
      },
    });
    const result = await clone.performOk(get(true));
    expect(result).toMatchObject({ undoable: false, message: 'Got all the history that the remote has.' });
    expect([await count(clone), await branches(clone)]).toEqual(['3', ['origin/main', 'origin/topic']]);
    expect((await clone.service.state()).shallow).toBe(false);
    expect(await clone.read('a.txt')).toBe('edited\n');
    expect(await clone.plan(get(true))).toMatchObject({ ok: false, problem: 'You already have the full history.' });
  });

  it('gets only its own branch when that’s enough', async () => {
    const { clone } = await shallowClone();
    await clone.performOk(get(false));
    expect([await count(clone), await branches(clone)]).toEqual(['3', ['origin/main']]);
  });

  it('doesn’t change the settings when they ask for every branch already', async () => {
    const { clone } = await shallowClone('--no-single-branch');
    expect(await clone.plan(get(true))).toMatchObject({ plan: { steps: [{ command: 'git fetch --unshallow origin' }] } });
    await clone.performOk(get(true));
    expect(await count(clone)).toBe('3');
  });

  it('uses the remote that the branch belongs to', async () => {
    const { clone } = await shallowClone();
    await clone.git('remote', 'rename', 'origin', 'work');
    await clone.git('remote', 'add', 'origin', 'https://example.invalid/nothing.git');
    await clone.performOk(get(false));
    expect(await count(clone)).toBe('3');
  });

  it('explains what’s wrong without a remote, or when it can’t be reached', async () => {
    const { clone } = await shallowClone();
    await clone.git('remote', 'set-url', 'origin', join(clone.root, 'nowhere'));
    expect(await clone.perform(get(false))).toMatchObject({ status: 'failed' });
    expect((await clone.service.state()).shallow).toBe(true);
    await clone.git('remote', 'remove', 'origin');
    expect(await clone.plan(get(true))).toMatchObject({ ok: false, problem: 'This repository isn’t connected to a remote.' });
  });

  it('is only noticed when that’s so', async () => {
    const test = await TestRepo.create();
    expect((await test.service.state()).shallow).toBe(false);
    expect(await test.plan(get(true))).toMatchObject({ ok: false, problem: 'You already have the full history.' });
  });
});

describe('without the older commits', () => {
  it('combining, going back and deleted files work with what’s there', async () => {
    const { clone } = await shallowClone();
    const oldest = await clone.git('rev-parse', 'HEAD');
    await clone.git('rm', '--quiet', 'a.txt');
    await clone.git('commit', '--quiet', '-m', 'Remove');
    const { readDeletedFiles } = await import('../../src/core/git/deletedFiles');
    expect((await readDeletedFiles(clone.repo, '')).files).toMatchObject([{ path: 'a.txt', before: oldest }]);
    await clone.performOk({ type: 'goBack', commit: oldest, message: 'Back' });
    expect(await clone.read('a.txt')).toBe('2\n');
    await clone.commitFile('b.txt', '1\n', 'More');
    const [before, tree] = [await clone.fingerprint(), await clone.git('rev-parse', 'HEAD^{tree}')];
    const planned = await clone.plan({ type: 'combineCommits', commit: oldest, message: 'One' });
    expect(planned).toMatchObject({ ok: false, problem: expect.stringContaining('is the oldest commit in this copy') });
    expect(await clone.fingerprint()).toBe(before);
    const second = await clone.git('rev-parse', 'HEAD~1');
    await clone.performOk({ type: 'combineCommits', commit: second, message: 'One' });
    expect(await clone.git('rev-parse', 'HEAD^{tree}')).toBe(tree);
  });
});

describe('the oldest commit of such a copy', () => {
  const oldestInCopy = { ok: false, problem: '“Third” is the oldest commit in this copy of the project, so Git can’t tell what came before it.' };

  it('can’t be built again, because Git would cut it off from its history', async () => {
    const { clone } = await shallowClone();
    const commit = await clone.git('rev-parse', 'HEAD');
    const amend: OperationRequest = { type: 'commit', message: 'Better', amend: true, all: false };
    const requests: OperationRequest[] = [
      amend,
      { type: 'uncommit' },
      { type: 'revert', commit },
      { type: 'changeAuthor', commit, name: 'Grace', email: 'grace@example.com', newer: false },
      { type: 'splitCommit', commit, paths: ['a.txt'], first: '1', second: '2' },
      { type: 'moveCommits', commit, name: 'new' },
      { type: 'rebase', base: null, items: [{ commit, action: 'reword', message: 'Better' }] },
    ];
    for (const request of requests) expect(await clone.plan(request), request.type).toMatchObject(oldestInCopy);
    await clone.commitFile('b.txt', '1\n', 'Mine');
    for (const request of requests.slice(2, 6)) expect(await clone.plan(request), request.type).toMatchObject(oldestInCopy);
    await clone.write('b.txt', '2\n');
    await clone.git('add', 'b.txt');
    expect(await clone.plan({ type: 'addToCommit', commit })).toMatchObject(oldestInCopy);
    // Commits of your own are fine.
    await clone.performOk(amend);
    await clone.git('switch', '--quiet', '--orphan', 'empty');
    await clone.commitFile('c.txt', '1\n', 'A real first commit');
    expect(await clone.plan({ type: 'cherryPick', commit })).toMatchObject(oldestInCopy);
    expect(await clone.plan({ type: 'copyCommits', commits: [commit] })).toMatchObject(oldestInCopy);
    await clone.performOk({ ...amend, message: 'Still the first' });
  });

  it('is like any other once the rest is there', async () => {
    const { clone, source } = await shallowClone();
    await clone.performOk(get(false));
    await clone.performOk({ type: 'commit', message: 'Better', amend: true, all: false });
    expect(await clone.git('merge-base', 'HEAD', 'origin/main')).toBe(await source.git('rev-parse', 'topic'));
  });
});
