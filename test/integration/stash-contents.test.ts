import { describe, expect, it } from 'vitest';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';
import { roundTrip } from '../helpers/roundTrip';

/** A stash with an edited, a deleted, a moved, a staged and an untracked file. */
async function withStash() {
  const test = await TestRepo.create();
  await test.commitFile('a.txt', 'old a\n');
  await test.commitFile('gone.txt', 'gone\n');
  await test.commitFile('src/before.txt', 'some text that is long enough to be found again\n');
  await test.write('a.txt', 'stashed a\n');
  await test.git('rm', '--quiet', 'gone.txt');
  await test.git('mv', 'src/before.txt', 'src/after.txt');
  await test.write('staged.txt', 'staged\n');
  await test.git('add', 'staged.txt');
  await test.write('docs/[new].txt', 'untracked\n');
  await test.performOk({ type: 'stash', message: 'Half done', untracked: true });
  const [stash] = (await test.service.state()).stashes;
  return { test, stash: stash!.oid };
}
const take = (stash: string, ...paths: string[]) => ({ type: 'takeStashed' as const, stash, paths });
const branch = (stash: string, name = 'later') => ({ type: 'branchFromStash' as const, stash, name });

describe('what’s in a stash', () => {
  it('lists every file, and which commit has it', async () => {
    const { test, stash } = await withStash();
    const files = await test.repo.stashContents(stash);
    const separate = await test.git('rev-parse', `${stash}^3`);
    expect(files).toEqual([
      { path: 'a.txt', kind: 'modified', commit: stash },
      { path: 'gone.txt', kind: 'deleted', commit: stash },
      { path: 'src/after.txt', origPath: 'src/before.txt', kind: 'renamed', commit: stash },
      { path: 'staged.txt', kind: 'added', commit: stash },
      { path: 'docs/[new].txt', kind: 'untracked', commit: separate },
    ]);
    // The comparison in the editor goes by the commit and the one before it.
    expect(await test.repo.blobExists(separate, 'docs/[new].txt')).toBe(true);
    expect(await test.repo.resolve(`${separate}^`)).toBeNull();
    await expect(test.repo.stashContents('--all')).rejects.toThrow();
  });

  it('has a file once that Git stopped tracking', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'a\n');
    await test.git('rm', '--quiet', '--cached', 'a.txt');
    await test.write('a.txt', 'mine\n');
    await test.git('stash', 'push', '--quiet', '--include-untracked');
    const stash = await test.git('rev-parse', 'stash@{0}');
    expect((await test.repo.stashContents(stash)).map(({ path, kind }) => [path, kind])).toEqual([['a.txt', 'untracked']]);
    expect(await test.repo.stashFiles(stash)).toEqual(['a.txt']);
    await test.performOk(take(stash, 'a.txt'));
    expect(await test.read('a.txt')).toBe('mine\n');
  });
});

describe('getting files out of a stash', () => {
  it('gets one file, keeps the stash, and can be undone', async () => {
    const { test, stash } = await withStash();
    expect(await test.plan(take(stash, 'a.txt'))).toMatchObject({
      plan: { risk: 'safe', warnings: [], steps: [{ command: "git restore '--source=stash@{0}' --worktree -- a.txt" }], files: { paths: ['a.txt'] } },
    });
    await roundTrip(test, take(stash, 'a.txt'));
    expect(await test.read('a.txt')).toBe('stashed a\n');
    expect(await test.read('staged.txt')).toBeNull();
    expect((await test.service.state()).stashes).toHaveLength(1);
    expect(await test.plan(take(stash, 'a.txt'))).toMatchObject({ ok: false, problem: 'You already have that version.' });
  });

  it('finds new files, moved ones, and names that look like patterns', async () => {
    const { test, stash } = await withStash();
    await test.write('docs/n.txt', 'mine\n');
    await roundTrip(test, take(stash, 'docs/[new].txt', 'src/after.txt', 'staged.txt'));
    expect(await test.read('docs/[new].txt')).toBe('untracked\n');
    expect(await test.read('src/after.txt')).toContain('long enough');
    expect(await test.read('src/before.txt')).toContain('long enough');
    expect(await test.read('docs/n.txt')).toBe('mine\n');
    expect(await test.git('diff', '--cached', '--name-only')).toBe('');
  });

  it('warns about your own changes, and brings them back', async () => {
    const { test, stash } = await withStash();
    await test.write('a.txt', 'staged a\n');
    await test.git('add', 'a.txt');
    await test.write('a.txt', 'newer a\n');
    await test.write('docs/[new].txt', 'my own\n');
    const request = take(stash, 'a.txt', 'docs/[new].txt');
    expect(await test.plan(request)).toMatchObject({
      plan: { risk: 'caution', warnings: ['This replaces your uncommitted changes in a.txt, docs/[new].txt.'] },
    });
    await roundTrip(test, request);
    expect(await test.git('show', ':a.txt')).toBe('staged a');
  });

  it('says when undo can’t bring back a large file, or when Git ignores yours', async () => {
    const { test, stash } = await withStash();
    await test.write('docs/[new].txt', 'x'.repeat(MAX_FILE_SIZE + 1));
    expect(await test.plan(take(stash, 'docs/[new].txt'))).toMatchObject({
      plan: { risk: 'danger', warnings: [expect.any(String), expect.stringContaining('Undo can’t bring back docs/[new].txt')] },
    });
    await test.write('docs/[new].txt', 'secret\n');
    await test.commitFile('.gitignore', 'docs/\n');
    expect(await test.plan(take(stash, 'docs/[new].txt'))).toMatchObject({
      plan: { risk: 'caution', warnings: [expect.stringContaining('This replaces docs/[new].txt, which Git ignores here')] },
    });
    await test.performOk(take(stash, 'docs/[new].txt'));
    await test.performOk({ type: 'undo' });
    expect(await test.read('docs/[new].txt')).toBe('secret\n');
  });

  it('goes by the stash, and not by its place in the list', async () => {
    const { test, stash } = await withStash();
    const planned = await test.plan(take(stash, 'a.txt'));
    await test.write('README.md', 'other\n');
    await test.performOk({ type: 'stash', message: 'Newer', untracked: false });
    const result = await test.service.execute(take(stash, 'a.txt'), planned.ok ? planned.plan.fingerprint : '');
    expect(result).toMatchObject({ status: 'changed', plan: { steps: [{ command: expect.stringContaining('stash@{1}') }] } });
    await test.performOk(take(stash, 'a.txt'));
    expect(await test.read('a.txt')).toBe('stashed a\n');
  });

  it('refuses what isn’t there', async () => {
    const { test, stash } = await withStash();
    for (const path of ['gone.txt', 'README.md', 'nothing.txt']) {
      expect(await test.plan(take(stash, path))).toMatchObject({ ok: false, problem: 'The stash doesn’t have a version of that file.' });
    }
    expect(await test.plan(take('0'.repeat(40), 'a.txt'))).toMatchObject({ ok: false, problem: 'That stash no longer exists.' });
  });
});

describe('a new branch from a stash', () => {
  it('fits even when the branch moved on, and can be undone', async () => {
    const { test, stash } = await withStash();
    const base = await test.git('rev-parse', 'HEAD');
    await test.commitFile('a.txt', 'something else\n', 'Move on');
    expect(await test.perform({ type: 'applyStash', stash, keep: true })).toMatchObject({ status: 'conflicts' });
    await test.performOk({ type: 'undo' });
    await roundTrip(test, branch(stash));
    expect(await test.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('later');
    expect(await test.git('rev-parse', 'HEAD')).toBe(base);
    expect(await test.read('a.txt')).toBe('stashed a\n');
    expect(await test.read('docs/[new].txt')).toBe('untracked\n');
    const state = await test.service.state();
    expect(state.stashes).toEqual([]);
    expect(state.staged.map((file) => file.path)).toContain('staged.txt');
  });

  it('keeps new files of your own that aren’t in the way', async () => {
    const { test, stash } = await withStash();
    await test.write('mine.txt', 'mine\n');
    await test.performOk(branch(stash));
    expect(await test.read('mine.txt')).toBe('mine\n');
  });

  it('refuses instead of stopping halfway', async () => {
    const { test, stash } = await withStash();
    expect(await test.plan(branch(stash, 'main'))).toMatchObject({ ok: false, problem: expect.stringContaining('already exists') });
    expect(await test.plan(branch(stash, 'no spaces'))).toMatchObject({ ok: false });
    expect(await test.plan(branch('0'.repeat(40)))).toMatchObject({ ok: false, problem: 'That stash no longer exists.' });
    await test.write('docs/[new].txt', 'mine\n');
    const occupied = { ok: false, problem: 'The stash has new files where you already have some: docs/[new].txt.' };
    expect(await test.plan(branch(stash))).toMatchObject(occupied);
    await test.commitFile('.gitignore', 'docs/\n');
    expect(await test.plan(branch(stash))).toMatchObject(occupied);
    await test.write('a.txt', 'edited\n');
    expect(await test.plan(branch(stash))).toMatchObject({ ok: false, problem: 'You have changes that aren’t committed.' });
  });

  it('replaces a file that the current branch has, and warns about commits without a branch', async () => {
    const { test, stash } = await withStash();
    await test.git('switch', '--quiet', '--detach');
    await test.commitFile('docs/[new].txt', 'committed\n', 'Lonely');
    expect(await test.plan(branch(stash))).toMatchObject({ plan: { risk: 'caution', commits: { total: 1, items: [{ subject: 'Lonely' }] } } });
    await roundTrip(test, branch(stash));
    expect(await test.read('docs/[new].txt')).toBe('untracked\n');
  });
});
