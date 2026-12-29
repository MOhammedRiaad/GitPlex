import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { damageObject, isIntact } from '../helpers/damage';
import { TestRepo } from '../helpers/testRepo';

let test: TestRepo;

beforeEach(async () => {
  test = await TestRepo.create();
  await test.git('config', 'gc.auto', '0');
  await test.commitFile('a.txt', 'one\n', 'First');
  await test.commitFile('dir/b [x].txt', 'old\n', 'Second');
  await test.commitFile('dir/b [x].txt', 'new\n', 'Third');
});

const check = () => test.service.check();
const repair = (download = false) => test.service.repair({ download });

describe('checking', () => {
  it('finds nothing in a healthy project, and changes nothing', async () => {
    const before = await test.fingerprint();
    expect(await check()).toEqual({ problems: [], more: 0, complete: true, harmless: 0, remotes: [], fixed: [], kept: null, trouble: null, details: '' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('names the file and the version', async () => {
    await damageObject(test, 'HEAD~1:dir/b [x].txt', 'gone');
    expect((await check()).problems).toEqual(['dir/b [x].txt, as it was in “Second”']);
  });

  it('knows staged versions from ones that are just the latest', async () => {
    await test.write('new.txt', 'staged\n');
    await test.git('add', 'new.txt');
    await damageObject(test, ':new.txt', 'gone');
    await damageObject(test, 'HEAD:a.txt', 'gone');
    expect((await check()).problems.sort()).toEqual(['a.txt, in the latest version', 'new.txt, as you staged it']);
  });

  it('says when Git couldn’t look at everything, and what it’s about', async () => {
    await damageObject(test, 'HEAD', 'empty');
    expect(await check()).toMatchObject({ complete: false, problems: ['The latest commit of “main”'] });
  });

  it('can be cancelled', async () => {
    await expect(test.service.check(AbortSignal.abort())).rejects.toMatchObject({ kind: 'cancelled' });
  });
});

describe('repairing without a remote', () => {
  it('takes the file on disk when that’s the missing version', async () => {
    await damageObject(test, 'HEAD:a.txt', 'garbage');
    const result = await repair();
    expect(result).toMatchObject({ problems: [], trouble: null, fixed: ['Moved a damaged file out of the way.', 'Took a missing part from your own files.'] });
    expect(isIntact(test)).toBe(true);
    // The damaged one is still there to look at.
    const kept = await readdir(result.kept!, { recursive: true, withFileTypes: true });
    expect(kept.filter((entry) => entry.isFile())).toHaveLength(1);
  });

  it('says what stays missing', async () => {
    await damageObject(test, 'HEAD~1:dir/b [x].txt', 'empty');
    expect(await repair()).toMatchObject({ problems: ['dir/b [x].txt, as it was in “Second”'], fixed: ['Moved a damaged file out of the way.'] });
    expect(await test.read('dir/b [x].txt')).toBe('new\n');
  });

  it('doesn’t call a file unstaged that never was', async () => {
    await test.write('a.txt', 'my own edit\n');
    await damageObject(test, 'HEAD:a.txt', 'gone');
    expect(await repair()).toMatchObject({ problems: ['a.txt, in the latest version'], fixed: [], kept: null });
    expect(await test.read('a.txt')).toBe('my own edit\n');
  });

  it('goes on when a staged version and the folder list of the latest one are both gone', async () => {
    await test.write('new.txt', 'staged\n');
    await test.git('add', 'new.txt');
    await test.write('new.txt', 'edited\n');
    await damageObject(test, ':new.txt', 'gone');
    await damageObject(test, 'HEAD^{tree}', 'gone');
    expect(await repair()).toMatchObject({ fixed: [], trouble: null, problems: expect.arrayContaining(['new.txt, as you staged it']) });
    expect(await test.read('new.txt')).toBe('edited\n');
  });

  it('points a branch that lost its place at its latest commit', async () => {
    const head = await test.git('rev-parse', 'HEAD');
    await test.write('a.txt', 'edited\n');
    await writeFile(join(test.root, '.git/refs/heads/main'), '');
    expect(await test.service.state()).toMatchObject({ damaged: true, head: { oid: null } });
    expect(await test.plan({ type: 'commit', message: 'x', amend: false, all: true })).toMatchObject({ ok: false, problem: expect.stringContaining('lost its place') });
    expect((await check()).problems).toEqual(['The branch “main”, which doesn’t say where it is anymore']);
    expect(await repair()).toMatchObject({ problems: [], fixed: ['“main” is back at “Third”.'] });
    expect(await test.git('rev-parse', 'HEAD')).toBe(head);
    expect((await test.service.state()).damaged).toBeUndefined();
    expect(await test.read('a.txt')).toBe('edited\n');
    expect(await test.git('status', '--short')).toBe(' M a.txt');
  });

  it('goes back to the newest complete version when the latest commit is gone', async () => {
    await writeFile(join(test.root, '.git/refs/heads/main'), '\0'.repeat(41));
    await damageObject(test, await lastLogged(), 'empty');
    const result = await repair();
    expect(result.fixed).toContain('“main” is back at “Second”, its newest version that’s still complete.');
    expect(result.problems).toEqual([]);
    expect(await test.read('dir/b [x].txt')).toBe('new\n');
  });

  it('makes a new list of staged files, and leaves the files alone', async () => {
    await test.write('a.txt', 'edited\n');
    await writeFile(join(test.root, '.git/index'), 'garbage');
    await expect(test.service.state()).rejects.toMatchObject({ kind: 'damaged' });
    expect((await check()).problems).toEqual(['The list of staged files, which can’t be read']);
    expect(await repair()).toMatchObject({ problems: [], fixed: [expect.stringMatching(/^Made a new list of staged files/)] });
    expect(await test.git('status', '--short')).toBe(' M a.txt');
  });

  it('unstages a file whose staged version is gone', async () => {
    await test.write('a.txt', 'staged\n');
    await test.git('add', 'a.txt');
    await test.write('a.txt', 'edited\n');
    await damageObject(test, ':a.txt', 'gone');
    expect((await check()).problems).toEqual(['a.txt, as you staged it']);
    expect(await repair()).toMatchObject({ problems: [], fixed: [expect.stringMatching(/^Unstaged a\.txt/)] });
    expect(await test.read('a.txt')).toBe('edited\n');
    expect(isIntact(test)).toBe(true);
  });

  it('works in another working folder, whose list of staged files is its own', async () => {
    await test.git('worktree', 'add', '--quiet', '-b', 'side', '../side');
    const side = await TestRepo.at(join(test.root, '../side'));
    await writeFile(join(side.repo.gitDir, 'index'), '');
    await damageObject(test, 'HEAD:a.txt', 'gone');
    expect(await side.service.repair({ download: false })).toMatchObject({ problems: [], trouble: null });
    expect(await side.git('status', '--short')).toBe('');
    expect(isIntact(test)).toBe(true);
  });

  it('says when it can’t move a damaged file, and claims nothing', async () => {
    await damageObject(test, 'HEAD:a.txt', 'garbage');
    await writeFile(join(test.repo.commonDir, 'gitplex-damaged'), 'in the way');
    expect(await repair()).toMatchObject({ fixed: [], kept: null, trouble: expect.stringContaining('out of the way. Close other programs'), problems: ['a.txt, in the latest version'] });
  });

  it('can be cancelled, and leaves nothing half done', async () => {
    await damageObject(test, 'HEAD:a.txt', 'garbage');
    await expect(test.service.repair({ download: false }, AbortSignal.abort())).rejects.toMatchObject({ kind: 'cancelled' });
    expect(await readdir(test.repo.commonDir)).not.toContain('gitplex-damaged');
  });
});

async function lastLogged(): Promise<string> {
  const log = await readFile(join(test.root, '.git/logs/refs/heads/main'), 'utf8');
  return log.trimEnd().split('\n').at(-1)!.split(' ')[1]!;
}
