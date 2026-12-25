import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const stash = (paths: string[], message = '') => ({ type: 'stash' as const, message, untracked: true, paths });
const status = async (test: TestRepo) => (await test.git('status', '--porcelain', '--untracked-files=all')).split('\n').filter(Boolean);

/** Names of the files in the newest stash, new ones included. */
async function contents(test: TestRepo) {
  const tracked = await test.git('diff', '--name-only', '--no-renames', 'stash@{0}^1', 'stash@{0}');
  const created = await test.git('ls-tree', '-r', '--name-only', 'stash@{0}^3').catch(() => '');
  return [...tracked.split('\n'), ...created.split('\n')].filter(Boolean).sort();
}

async function withFiles(...paths: string[]) {
  const test = await TestRepo.create();
  for (const path of paths) await test.write(path, 'one\ntwo\nthree\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Files');
  return test;
}

describe('stashing only some files', () => {
  it('leaves everything else alone, and can be undone', async () => {
    const test = await withFiles('a.txt', 'b.txt', '[a].txt');
    await test.write('a.txt', 'edited\n');
    await test.write('b.txt', 'edited\n');
    await test.write('[a].txt', 'edited\n');
    await test.write('new.txt', 'new\n');
    await test.write('other.txt', 'new\n');
    const before = await test.fingerprint();
    // “[a].txt” would mean “a.txt” as a pattern.
    await test.performOk(stash(['[a].txt', 'new.txt'], 'Part'));
    expect(await status(test)).toEqual([' M a.txt', ' M b.txt', '?? other.txt']);
    expect(await contents(test)).toEqual(['[a].txt', 'new.txt']);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    await test.performOk({ type: 'applyStash', stash: (await test.service.state()).stashes[0]!.oid, keep: false });
    expect((await status(test)).sort()).toEqual([' M [a].txt', ' M a.txt', ' M b.txt', '?? new.txt', '?? other.txt']);
  });

  it('keeps other files staged, and out of the stash', async () => {
    const test = await withFiles('a.txt', 'b.txt', 'gone.txt', 'old.txt', 'mode.txt');
    await test.write('a.txt', 'edited\n');
    await test.write('b.txt', 'staged\n');
    await test.write('.gitignore', '*.log\n');
    await test.write('forced.log', 'x\n');
    await test.git('add', '--force', 'b.txt', '.gitignore', 'forced.log');
    await test.git('rm', '--quiet', 'gone.txt');
    await test.git('mv', 'old.txt', 'moved.txt');
    const others = (await status(test)).filter((line) => !line.endsWith(' a.txt'));
    await test.performOk(stash(['a.txt']));
    expect(await status(test)).toEqual(others);
    expect(await contents(test)).toEqual(['a.txt']);

    // Git’s own command would bring back “b.txt” too, and conflict here.
    await test.git('commit', '--quiet', '-m', 'Others');
    await test.commitFile('b.txt', 'later\n');
    const { stashes } = await test.service.state();
    await test.performOk({ type: 'applyStash', stash: stashes[0]!.oid, keep: false });
    expect(await test.read('b.txt')).toBe('later\n');
    expect(await status(test)).toEqual([' M a.txt']);
  });

  it('says when a file with only some lines staged gets unstaged', async () => {
    const test = await withFiles('a.txt', 'b.txt');
    await test.write('a.txt', 'edited\n');
    await test.write('b.txt', 'ONE\ntwo\nthree\n');
    await test.git('add', 'b.txt');
    await test.write('b.txt', 'ONE\ntwo\nTHREE\n');
    const before = await test.fingerprint();
    const planned = await test.plan(stash(['a.txt']));
    expect(planned.ok && planned.plan.warnings).toEqual([expect.stringContaining('b.txt won’t be staged anymore')]);
    await test.performOk(stash(['a.txt']));
    expect(await status(test)).toEqual([' M b.txt']);
    expect(await test.read('b.txt')).toBe('ONE\ntwo\nTHREE\n');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('takes both names of a renamed file', async () => {
    const test = await withFiles('old.txt', 'b.txt');
    await test.git('mv', 'old.txt', 'renamed.txt');
    await test.write('b.txt', 'edited\n');
    const before = await test.fingerprint();
    await test.performOk(stash(['renamed.txt']));
    expect(await status(test)).toEqual([' M b.txt']);
    expect(await test.read('old.txt')).toBe('one\ntwo\nthree\n');
    const { stashes } = await test.service.state();
    await test.performOk({ type: 'applyStash', stash: stashes[0]!.oid, keep: false });
    expect(await test.read('old.txt')).toBeNull();
    expect(await test.read('renamed.txt')).toBe('one\ntwo\nthree\n');
    for (let i = 0; i < 2; i++) await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('stashes staged and unstaged changes of a chosen file, and deletions', async () => {
    const test = await withFiles('a.txt', 'gone.txt', 'b.txt');
    await test.write('a.txt', 'staged\n');
    await test.write('added.txt', 'added\n');
    await test.git('add', '--all');
    await test.write('a.txt', 'staged and edited\n');
    await test.remove('gone.txt');
    await test.write('b.txt', 'edited\n');
    await test.performOk(stash(['a.txt', 'gone.txt', 'added.txt']));
    expect(await status(test)).toEqual([' M b.txt']);
    expect(await contents(test)).toEqual(['a.txt', 'added.txt', 'gone.txt']);
    const { stashes } = await test.service.state();
    await test.performOk({ type: 'applyStash', stash: stashes[0]!.oid, keep: false });
    expect(await test.read('a.txt')).toBe('staged and edited\n');
    expect(await test.read('added.txt')).toBe('added\n');
    expect(await test.read('gone.txt')).toBeNull();
  });

  it('refuses files without changes, and a file that a folder replaced', async () => {
    const test = await withFiles('a.txt', 'thing');
    expect(await test.plan(stash(['a.txt']))).toMatchObject({ ok: false });
    await test.remove('thing');
    await test.write('thing/inside.txt', 'x\n');
    expect(await test.plan(stash([]))).toMatchObject({ ok: false, problem: 'Choose at least one file.' });
    expect(await test.plan(stash(['a.txt']))).toMatchObject({ ok: false, problem: expect.stringContaining('no changes anymore') });
    expect(await test.plan(stash(['thing']))).toMatchObject({ ok: false, problem: expect.stringContaining('replace each other') });
    await test.performOk(stash(['thing', 'thing/inside.txt']));
    expect(await status(test)).toEqual([]);
  });

  it('puts back what was staged when Git can’t stash', async () => {
    const test = await withFiles('a.txt', 'b.txt');
    await test.write('a.txt', 'edited\n');
    await test.write('b.txt', 'staged\n');
    await test.git('add', 'b.txt');
    // Git can’t write a stash over a folder.
    await test.write('.git/refs/stash/blocked', '');
    const before = await status(test);
    expect(await test.perform(stash(['a.txt']))).toMatchObject({ status: 'failed' });
    expect(await status(test)).toEqual(before);
    expect(await test.read('a.txt')).toBe('edited\n');
  });
});
