import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

let test: TestRepo;
const MINE = 'password=mine\n';
const keep = (path = 'conf', on = true): OperationRequest => ({ type: 'keepToYourself', path, keep: on });
const kept = async () => (await test.service.state()).kept;

beforeEach(async () => {
  test = await TestRepo.create();
  await test.commitFile('conf', 'password=\n', 'Add conf');
  await test.commitFile('other', 'a\n', 'Add other');
});

/** A branch whose newest commit changes the file. */
async function theirs(): Promise<string> {
  await test.git('switch', '--quiet', '--create', 'theirs');
  const oid = await test.commitFile('conf', 'password=theirs\n', 'Change conf');
  await test.git('switch', '--quiet', 'main');
  return oid;
}

async function keepMine() {
  await test.write('conf', MINE);
  await test.performOk(keep());
}

describe('keeping changes to yourself', () => {
  it('hides them from Git, and shows them again', async () => {
    await test.write('conf', MINE);
    expect(await test.plan(keep())).toMatchObject({ ok: true, needsConfirm: true, plan: { undo: { available: false }, steps: [{ command: 'git update-index --skip-worktree -- conf' }] } });
    await test.performOk(keep());
    expect(await test.service.state()).toMatchObject({ kept: ['conf'], unstaged: [], undo: null });
    await test.performOk(keep('conf', false));
    expect(await test.service.state()).toMatchObject({ kept: [], unstaged: [{ path: 'conf', kind: 'modified' }] });
    expect(await test.read('conf')).toBe(MINE);
  });

  it('works for names that look like patterns or options', async () => {
    for (const path of ['[a].txt', '-x', 'ünï cödé.txt']) {
      await test.write(path, 'a\n');
      await test.git('add', '--all');
      await test.git('commit', '--quiet', '-m', path);
      await test.write(path, 'b\n');
      await test.performOk(keep(path));
      expect(await kept()).toEqual([path]);
      await test.performOk(keep(path, false));
    }
  });

  it('leaves them out of commits and stashes', async () => {
    await keepMine();
    await test.write('other', 'b\n');
    await test.performOk({ type: 'commit', message: 'Other', amend: false, all: true });
    expect(await test.git('show', '--format=', '--name-only', 'HEAD')).toBe('other');
    await test.write('other', 'c\n');
    await test.performOk({ type: 'stash', message: '', untracked: true });
    expect(await test.read('conf')).toBe(MINE);
    await test.performOk({ type: 'undo' });
    await test.performOk({ type: 'discard', paths: ['other'] });
    expect(await test.read('conf')).toBe(MINE);
    expect(await kept()).toEqual(['conf']);
  });

  it('stays when switching to a branch with the same version', async () => {
    await test.git('branch', 'same');
    await keepMine();
    await test.performOk({ type: 'switchBranch', branch: 'same' });
    await test.performOk({ type: 'undo' });
    expect(await test.read('conf')).toBe(MINE);
    expect(await kept()).toEqual(['conf']);
  });

  it.each([
    ['a file without changes', keep('other'), '“other” has no changes to keep to yourself.'],
    ['a file that isn’t there', keep('nothing'), '“nothing” has no changes to keep to yourself.'],
    ['one that isn’t kept', keep('other', false), 'You don’t keep “other” to yourself.'],
  ])('refuses %s', async (_, operation, problem) => {
    expect(await test.plan(operation)).toMatchObject({ ok: false, problem });
  });

  it('refuses new files, staged changes and a second time', async () => {
    await test.write('new', 'x\n');
    expect(await test.plan(keep('new'))).toMatchObject({ ok: false, suggestion: 'Ignore it instead.' });
    await test.write('conf', MINE);
    await test.git('add', 'conf');
    expect(await test.plan(keep())).toMatchObject({ ok: false, problem: '“conf” has staged changes.' });
    await test.git('restore', '--staged', 'conf');
    await test.performOk(keep());
    expect(await test.plan(keep())).toMatchObject({ ok: false, problem: 'You already keep “conf” to yourself.' });
  });
});

describe('an action that would change a file somebody keeps', () => {
  const refused = { ok: false, problem: 'You keep your own version of conf, and this would change it.' };

  it('stops before it does anything', async () => {
    const oid = await theirs();
    const older = await test.git('rev-parse', 'HEAD~2');
    await keepMine();
    const before = await test.fingerprint();
    const items = (await test.git('rev-list', '--reverse', 'HEAD~2..HEAD')).split('\n').map((commit) => ({ commit, action: 'pick' as const }));
    const operations: OperationRequest[] = [
      { type: 'switchBranch', branch: 'theirs' },
      { type: 'merge', source: 'theirs', strategy: 'auto' },
      { type: 'merge', source: 'theirs', strategy: 'rebase' },
      { type: 'cherryPick', commit: oid },
      { type: 'copyCommits', commits: [oid] },
      { type: 'checkoutCommit', commit: oid },
      { type: 'createBranch', name: 'new', startPoint: oid, checkout: true },
      { type: 'takeVersion', commit: oid, paths: ['conf'] },
      { type: 'moveBranch', commit: oid, keep: 'uncommitted' },
      { type: 'moveBranch', commit: oid, keep: 'nothing' },
      { type: 'moveBranch', commit: oid, keep: 'unstaged' },
      { type: 'goBack', commit: older, message: 'Back' },
      { type: 'revert', commit: items[0]!.commit },
      { type: 'revertCommits', commits: [items[0]!.commit] },
      { type: 'rebase', base: older, items: items.map((item, index) => ({ ...item, action: index === 0 ? 'edit' : 'pick' })) },
      { type: 'changeAuthor', commit: items[0]!.commit, name: 'A', email: 'a@example.com', newer: false },
      { type: 'bisectStart', good: older },
      { type: 'renameFile', path: 'conf', to: 'conf2' },
      { type: 'setRunnable', path: 'conf', runnable: true },
      { type: 'removeFromHistory', path: 'conf', ignore: true },
      { type: 'ignore', path: 'conf', pattern: '/conf', shared: true },
    ];
    for (const operation of operations) {
      expect(await test.plan(operation), JSON.stringify(operation)).toMatchObject(refused);
    }
    expect(await test.fingerprint()).toBe(before);
  });

  it('goes for a folder that gets renamed too', async () => {
    await test.commitFile('folder/deep/conf', 'a\n');
    await test.write('folder/deep/conf', MINE);
    await test.performOk(keep('folder/deep/conf'));
    expect(await test.plan({ type: 'renameFile', path: 'folder', to: 'moved' })).toMatchObject({ ok: false, problem: expect.stringContaining('folder/deep/conf') });
  });

  it('goes for stashes and recovery', async () => {
    await test.write('conf', 'password=stashed\n');
    await test.performOk({ type: 'stash', message: '', untracked: true });
    const [stash] = (await test.service.state()).stashes;
    const [entry] = (await test.service.recovery()).entries;
    await keepMine();
    expect(await test.plan({ type: 'applyStash', stash: stash!.oid, keep: false })).toMatchObject(refused);
    expect(await test.plan({ type: 'takeStashed', stash: stash!.oid, paths: ['conf'] })).toMatchObject(refused);
    expect(await test.plan({ type: 'restoreFiles', entry: entry!.id, paths: ['conf'] })).toMatchObject(refused);
    expect(await test.read('conf')).toBe(MINE);
  });

  it('goes for undo, which couldn’t see the changes', async () => {
    await test.write('conf', 'password=older\n');
    await test.performOk({ type: 'discard', paths: ['conf'] });
    await keepMine();
    expect(await test.plan({ type: 'undo' })).toMatchObject(refused);
    await test.performOk(keep('conf', false));
    expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: true, plan: { risk: 'danger' } });
  });

  it('says why when only Git finds out, such as after a pull', async () => {
    const { local, remote } = await TestRepo.withRemote();
    test = local;
    await test.commitFile('conf', 'password=\n');
    await test.git('push', '--quiet');
    const other = await TestRepo.clone(remote);
    await other.commitFile('conf', 'password=theirs\n');
    await other.git('push', '--quiet');
    await keepMine();
    const result = await test.perform({ type: 'pull', strategy: 'merge' });
    expect(result).toMatchObject({ status: 'failed', message: `${refused.problem} So Git stopped.`, suggestion: expect.stringContaining('“Kept to yourself”') });
    expect(await test.read('conf')).toBe(MINE);
    // After showing it again and committing, the pull works.
    await test.performOk(keep('conf', false));
    await test.performOk({ type: 'commit', message: 'Mine', amend: false, all: true });
    expect(await test.perform({ type: 'pull', strategy: 'merge' })).toMatchObject({ status: 'conflicts' });
  });

  it('leaves nothing half done after a pull with a rebase', async () => {
    const { local, remote } = await TestRepo.withRemote();
    test = local;
    await test.commitFile('conf', 'password=\n');
    await test.git('push', '--quiet');
    const other = await TestRepo.clone(remote);
    await other.commitFile('other', 'new\n');
    await other.git('push', '--quiet');
    // Both commits are only here, and together they don’t change the file.
    await test.commitFile('conf', 'password=changed\n');
    await test.commitFile('conf', 'password=\n');
    await keepMine();
    const before = await test.git('rev-parse', 'HEAD');
    const planned = await test.plan({ type: 'pull', strategy: 'rebase' });
    if (planned.ok) expect(await test.perform({ type: 'pull', strategy: 'rebase' })).toMatchObject({ message: expect.stringContaining('You keep your own version of conf') });
    expect(await test.read('conf')).toBe(MINE);
    if ((await test.service.state()).inProgress) await test.performOk({ type: 'abort' });
    expect(await test.git('rev-parse', 'HEAD')).toBe(before);
    expect(await test.git('branch', '--show-current')).toBe('main');
    expect(await test.read('conf')).toBe(MINE);
    expect(await kept()).toEqual(['conf']);
  });

  it('doesn’t get in the way of others', async () => {
    await test.git('switch', '--quiet', '--create', 'side');
    const oid = await test.commitFile('other', 'b\n');
    await test.git('switch', '--quiet', 'main');
    await keepMine();
    await test.performOk({ type: 'merge', source: 'side', strategy: 'no-ff' });
    await test.performOk({ type: 'undo' });
    await test.performOk({ type: 'cherryPick', commit: oid });
    await test.performOk({ type: 'takeVersion', commit: await test.git('rev-parse', 'HEAD~1'), paths: ['other'] });
    expect(await test.read('conf')).toBe(MINE);
    expect(await kept()).toEqual(['conf']);
  });
});

describe('folders', () => {
  it('can’t be hidden while something is kept, and the other way around', async () => {
    await test.commitFile('folder/file', 'a\n');
    await test.commitFile('folder2/file', 'a\n');
    await test.write('folder/file', 'b\n');
    await test.performOk(keep('folder/file'));
    expect(await test.plan({ type: 'showFolders', folders: ['folder2'] })).toMatchObject({ ok: false, problem: expect.stringContaining('folder/file') });
    await test.performOk(keep('folder/file', false));
    await test.performOk({ type: 'discard', paths: ['folder/file'] });
    await test.performOk({ type: 'showFolders', folders: ['folder2'] });
    await test.write('conf', MINE);
    expect((await test.service.state()).kept).toEqual([]);
    expect(await test.plan(keep())).toMatchObject({ ok: false, suggestion: 'Show all folders under Project setup first.' });
    // Git 2.25 only shows them again without other changes.
    await test.performOk({ type: 'discard', paths: ['conf'] });
    await test.performOk({ type: 'showAllFolders' });
    await test.write('conf', MINE);
    await test.performOk(keep());
    expect(await kept()).toEqual(['conf']);
  });

  it('with kept changes aren’t removed', async () => {
    await test.performOk({ type: 'addWorktree', branch: 'side', create: true, folder: '' });
    const { path } = (await test.service.state()).worktrees.find((tree) => !tree.current)!;
    const other = await TestRepo.at(path);
    await other.write('conf', MINE);
    await other.performOk(keep());
    expect(await test.plan({ type: 'removeWorktree', path })).toMatchObject({ ok: false });
    expect(await other.read('conf')).toBe(MINE);
  });
});
