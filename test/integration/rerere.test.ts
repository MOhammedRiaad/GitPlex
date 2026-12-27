import { rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { conflictId, rememberedIds } from '../../src/core/git/rerere';
import { readSetup } from '../../src/core/git/setup';
import type { OperationRequest } from '../../src/shared/types';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

const forgetAll: OperationRequest = { type: 'forgetAllSolutions' };
const forget = (path: string): OperationRequest => ({ type: 'forgetSolution', path });
const problem = async (test: TestRepo, request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};
const commands = async (test: TestRepo, request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? planned.plan.steps.map((step) => step.command) : planned.problem;
};
const settled = async (test: TestRepo) => (await test.service.state()).remembered ?? [];
const count = async (test: TestRepo) => (await rememberedIds(test.repo)).size;
const merge = (test: TestRepo) => test.git('merge', 'other').catch(() => '');

/** Merges, solves the conflict in `path` as “solved”, and goes back to before the merge. */
async function solve(test: TestRepo, path: string, solution = 'solved\n') {
  await merge(test);
  await test.write(path, solution);
  await test.git('add', '--', path);
  await test.git('commit', '--quiet', '--no-edit');
  await test.git('reset', '--hard', '--quiet', 'HEAD~1');
}

async function conflictIn(path: string, options: { crlf?: boolean; added?: boolean } = {}): Promise<TestRepo> {
  const test = await TestRepo.create();
  if (options.crlf) await test.git('config', 'core.autocrlf', 'true');
  await test.git('config', 'rerere.enabled', 'true');
  if (!options.added) await test.commitFile(path, 'one\nbase\nend\n', 'Base');
  await test.git('switch', '--quiet', '-c', 'other');
  await test.commitFile(path, 'one\ntheirs\nend\n', 'Theirs');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile(path, 'one\nours\nend\n', 'Ours');
  return test;
}

describe('a conflict that Git filled in from memory', () => {
  const paths = ['shared.txt', 'my folder/a “file” ünï.txt', '-dash.txt'];
  it.each(paths)('is named for %s, and forgetting it brings both versions back', async (path) => {
    const test = await conflictIn(path);
    await merge(test);
    expect(await settled(test)).toEqual([]);
    await test.git('merge', '--abort');
    await solve(test, path);
    await merge(test);
    expect(await test.read(path)).toBe('solved\n');
    expect(await settled(test)).toEqual([path]);

    expect(await commands(test, forget(path))).toHaveLength(2);
    const done = await test.performOk(forget(path));
    expect(done.undoable).toBe(false);
    expect(await test.read(path)).toContain('<<<<<<< ');
    expect(await test.read(path)).toContain('theirs\n');
    expect(await settled(test)).toEqual([]);
    expect(await count(test)).toBe(0);

    // Git records what is decided now, instead of what was forgotten.
    await test.write(path, 'differently\n');
    await test.git('add', '--', path);
    await test.git('commit', '--quiet', '--no-edit');
    await test.git('reset', '--hard', '--quiet', 'HEAD~1');
    await merge(test);
    expect(await test.read(path)).toBe('differently\n');
  });

  it('keeps what was in the file, under “Recover lost work”', async () => {
    const test = await conflictIn('shared.txt');
    await solve(test, 'shared.txt');
    await merge(test);
    await test.write('shared.txt', 'solved\nand improved by hand\n');
    await test.performOk(forget('shared.txt'));
    const entry = (await test.service.recovery()).entries.find(({ label }) => label.includes('shared.txt'))!;
    await test.git('merge', '--abort');
    await test.performOk({ type: 'restoreFiles', entry: entry.id, paths: ['shared.txt'] });
    expect(await test.read('shared.txt')).toBe('solved\nand improved by hand\n');
  });

  it('works with files that Git writes with Windows line endings', async () => {
    const test = await conflictIn('win.txt', { crlf: true });
    await solve(test, 'win.txt');
    await merge(test);
    expect(await settled(test)).toEqual(['win.txt']);
    const planned = await test.plan(forget('win.txt'));
    expect(planned.ok && planned.plan.summary).toContain('Windows line endings');
    await test.performOk(forget('win.txt'));
    expect(await test.read('win.txt')).toContain('<<<<<<< ');
    expect(await count(test)).toBe(0);
    await test.write('win.txt', 'differently\n');
    await test.git('add', '--', 'win.txt');
    await test.git('commit', '--quiet', '--no-edit');
    await test.git('reset', '--hard', '--quiet', 'HEAD~1');
    await merge(test);
    expect((await test.read('win.txt'))?.replaceAll('\r\n', '\n')).toBe('differently\n');
  });

  it.each(['diff3', 'zdiff3'])('is found when conflicts are written in the %s style', async (style) => {
    const test = await TestRepo.create();
    // Git before 2.35 doesn’t know the newer style.
    const [major, minor] = test.repo.gitVersion;
    await test.git('config', 'merge.conflictStyle', major === 2 && minor < 35 ? 'diff3' : style);
    await test.git('config', 'rerere.enabled', 'true');
    await test.commitFile('a.txt', 'one\nbase\nend\nkeep\nbase too\n', 'Base');
    await test.git('switch', '--quiet', '-c', 'other');
    // Both sides start and end alike, which the newer style leaves out of the conflict.
    await test.commitFile('a.txt', 'one\nsame\ntheirs\nalike\nend\nkeep\nthere\n', 'Theirs');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('a.txt', 'one\nsame\nours\nalike\nend\nkeep\nhere\n', 'Ours');
    await solve(test, 'a.txt');
    await merge(test);
    expect(await test.read('a.txt')).toBe('solved\n');
    expect(await settled(test)).toEqual(['a.txt']);
    await test.performOk(forget('a.txt'));
    expect(await test.read('a.txt')).toContain('<<<<<<< ');
    expect(await count(test)).toBe(0);
  });

  it('is found for a file that both sides added', async () => {
    const test = await conflictIn('new.txt', { added: true });
    await solve(test, 'new.txt');
    await merge(test);
    expect(await settled(test)).toEqual(['new.txt']);
    await test.performOk(forget('new.txt'));
    expect(await test.read('new.txt')).toContain('<<<<<<< ');
  });

  it('isn’t claimed for a file the user solved by hand, or when remembering is off', async () => {
    const test = await conflictIn('shared.txt');
    await test.git('switch', '--quiet', '-c', 'twin');
    await test.git('switch', '--quiet', 'main');
    await solve(test, 'shared.txt');
    await merge(test);
    await test.git('config', 'rerere.enabled', 'false');
    expect(await settled(test)).toEqual([]);
    await test.git('merge', '--abort');
    // A different conflict in the same file: the memory doesn’t fit it.
    await test.commitFile('shared.txt', 'one\nanother\nend\n', 'Another');
    await test.git('config', 'rerere.enabled', 'true');
    await merge(test);
    await test.write('shared.txt', 'by hand\n');
    expect(await settled(test)).toEqual([]);
    expect(await problem(test, forget('shared.txt'))).toBe('Git didn’t settle this file from memory.');
  });

  it('isn’t forgotten when the file was marked as resolved meanwhile', async () => {
    const test = await conflictIn('shared.txt');
    await solve(test, 'shared.txt');
    await merge(test);
    const planned = await test.plan(forget('shared.txt'));
    await test.git('add', '--', 'shared.txt');
    const result = planned.ok && (await test.service.execute(forget('shared.txt'), planned.plan.fingerprint));
    expect(result && result.status).not.toBe('done');
    expect(await test.read('shared.txt')).toBe('solved\n');
    expect(await count(test)).toBe(1);
  });
});

describe('forgetting every remembered solution', () => {
  it('is counted on the setup page, empties the folder and keeps the files and commits', async () => {
    const test = await conflictIn('shared.txt');
    expect((await readSetup(test.repo)).memory).toEqual({ ok: true, value: 0 });
    expect(await problem(test, forgetAll)).toBe('Git hasn’t remembered any solution here.');
    await solve(test, 'shared.txt');
    expect((await readSetup(test.repo)).memory).toEqual({ ok: true, value: 1 });
    const before = await test.fingerprint();
    const done = await test.performOk(forgetAll);
    expect(done.undoable).toBe(false);
    expect(done.message).toBe('Forgot 1 remembered solution.');
    expect(await count(test)).toBe(0);
    expect(await test.fingerprint()).toBe(before);
    // Git still remembers what comes next.
    await solve(test, 'shared.txt');
    expect(await count(test)).toBe(1);
  });

  it('removes a link in the folder without touching what it leads to', async () => {
    const test = await conflictIn('shared.txt');
    await solve(test, 'shared.txt');
    const outside = await temporaryFolder();
    const other = await TestRepo.create({ commit: false });
    await other.write('precious.txt', 'keep\n');
    await symlink(other.root, join(test.repo.commonDir, 'rr-cache', 'link'), 'junction');
    await symlink(outside, join(test.repo.commonDir, 'rr-cache', 'link2'), 'junction');
    await test.performOk(forgetAll);
    expect(await other.read('precious.txt')).toBe('keep\n');
    expect(await test.read('.git/rr-cache/link/precious.txt')).toBeNull();
  });

  it('refuses when the whole folder is a link', async () => {
    const test = await conflictIn('shared.txt');
    const elsewhere = await TestRepo.create({ commit: false });
    await elsewhere.write('abc/postimage', 'x\n');
    await rm(join(test.repo.commonDir, 'rr-cache'), { recursive: true, force: true });
    await symlink(elsewhere.root, join(test.repo.commonDir, 'rr-cache'), 'junction');
    expect(await count(test)).toBe(0);
    expect(await problem(test, forgetAll)).not.toBeNull();
    expect(await elsewhere.read('abc/postimage')).toBe('x\n');
  });

  it('isn’t possible while a merge is waiting', async () => {
    const test = await conflictIn('shared.txt');
    await solve(test, 'shared.txt');
    await merge(test);
    expect(await problem(test, forgetAll)).not.toBeNull();
  });
});

describe('the name of a conflict', () => {
  it('doesn’t depend on which side is which', () => {
    const one = conflictId(Buffer.from('<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n'), 'sha1');
    expect(conflictId(Buffer.from('<<<<<<< c\ny\n||||||| base\nz\n=======\nx\n>>>>>>> d\n'), 'sha1')).toBe(one);
    expect(conflictId(Buffer.from('no conflict\n'), 'sha1')).toBeNull();
  });
});
