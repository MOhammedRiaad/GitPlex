import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const request = { type: 'fixLineEndings' } as const;

/** Undo is exact. Redo writes files the way Git checks them out with the new rule. */
async function roundTrip(test: TestRepo) {
  const forGit = async () => [await test.git('ls-files', '--stage'), await test.git('status', '--porcelain')];
  const before = await test.fingerprint();
  await test.performOk(request);
  const after = await forGit();
  await test.performOk({ type: 'undo' });
  expect(await test.fingerprint()).toBe(before);
  await test.performOk({ type: 'redo' });
  expect(await forGit()).toEqual(after);
}

/** Files with each kind of line ending, stored as they are. */
async function mixed(setting = 'false') {
  const test = await TestRepo.create();
  await test.git('config', 'core.autocrlf', 'false');
  await test.write('windows.txt', 'a\r\nb\r\n');
  await test.write('both.txt', 'a\nb\r\n');
  await test.write('unix.txt', 'a\nb\n');
  await test.write('folder/ü name.txt', 'x\r\n');
  await test.write('picture.bin', Buffer.from([0, 13, 10, 0, 13, 10]));
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Mixed');
  await test.git('config', 'core.autocrlf', setting);
  return test;
}

const stored = async (test: TestRepo, path: string) => (await test.repo.read(['show', `:${path}`])).stdout;

describe('fixing line endings', () => {
  it.each(['false', 'input', 'true'])('stores every text file the same way with autocrlf %s, and can be undone', async (setting) => {
    const test = await mixed(setting);
    const planned = await test.plan(request);
    expect(planned).toMatchObject({ ok: true, plan: { risk: 'caution', files: { paths: ['both.txt', 'folder/ü name.txt', 'windows.txt'] } } });
    await roundTrip(test);
    expect(await stored(test, 'windows.txt')).toBe('a\nb\n');
    expect(await stored(test, 'both.txt')).toBe('a\nb\n');
    expect(await stored(test, 'folder/ü name.txt')).toBe('x\n');
    expect(await stored(test, '.gitattributes')).toBe('* text=auto\n');
    expect((await test.git('diff', '--cached', '--name-only', '-z')).split('\0').filter(Boolean)).toEqual(['.gitattributes', 'both.txt', 'folder/ü name.txt', 'windows.txt']);
    expect(await test.git('diff', '--name-only')).toBe('');
    await test.performOk({ type: 'commit', message: 'Fix line endings', amend: false, all: false });
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(await test.plan(request)).toMatchObject({ ok: false, problem: 'Every text file already has the same line endings.' });
  });

  it('clears files where every line shows as changed', async () => {
    const test = await mixed();
    await test.write('unix.txt', 'a\r\nb\r\n');
    await test.write('windows.txt', 'a\nb\n');
    expect((await test.service.state()).unstaged).toHaveLength(2);
    await test.performOk(request);
    const { staged, unstaged } = await test.service.state();
    expect(unstaged).toEqual([]);
    expect(staged.map(({ path }) => path)).not.toContain('unix.txt');
    await test.performOk({ type: 'undo' });
    expect(await test.read('unix.txt')).toBe('a\r\nb\r\n');
    expect((await test.service.state()).unstaged).toHaveLength(2);
  });

  it('leaves files alone that have a rule of their own', async () => {
    const test = await mixed();
    await test.write('.gitattributes', '# ours\r\nwindows.txt -text\r\n*.bat eol=crlf\r\n');
    await test.write('run.bat', 'x\r\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Rules');
    await test.performOk(request);
    expect(await stored(test, 'windows.txt')).toBe('a\r\nb\r\n');
    expect(await stored(test, 'run.bat')).toBe('x\n');
    expect(await test.read('run.bat')).toBe('x\r\n');
    expect(await test.read('.gitattributes')).toBe('* text=auto\r\n# ours\r\nwindows.txt -text\r\n*.bat eol=crlf\r\n');
  });

  it('works when Git is set to refuse such changes', async () => {
    const test = await mixed();
    await test.git('config', 'core.safecrlf', 'true');
    await roundTrip(test);
    expect(await stored(test, 'windows.txt')).toBe('a\nb\n');
  });

  it('adds only the rule when all files are fine', async () => {
    const test = await TestRepo.create();
    expect(await test.plan(request)).toMatchObject({ ok: true, plan: { risk: 'safe', steps: [{}, {}] } });
    await roundTrip(test);
    expect(await test.git('diff', '--cached', '--name-only')).toBe('.gitattributes');
  });

  it('uses a rule that’s there but not staged', async () => {
    const test = await mixed();
    await test.write('.gitattributes', '* text=auto\n');
    await test.performOk(request);
    expect(await test.git('diff', '--cached', '--name-only', '--', 'windows.txt', '.gitattributes')).toBe('.gitattributes\nwindows.txt');
    expect(await test.read('.gitattributes')).toBe('* text=auto\n');
  });

  // Redo writes them as Git does, and what that is depends on the system.
  it.each([
    ['lf', 'x\n'],
    ['crlf', 'x\r\n'],
  ])('keeps new files out of it, where lines end with %s', async (eol, redone) => {
    const test = await mixed();
    await test.git('config', 'core.eol', eol);
    await test.write('new.txt', 'x\r\n');
    await roundTrip(test);
    expect(await test.git('status', '--porcelain', '--', 'new.txt')).toBe('?? new.txt');
    expect(await test.read('new.txt')).toBe(redone);
    await test.performOk({ type: 'undo' });
    expect(await test.read('new.txt')).toBe('x\r\n');
  });

  it('refuses when other changes would get mixed in', async () => {
    const test = await mixed();
    await test.write('unix.txt', 'a\r\nchanged\r\n');
    expect(await test.plan(request)).toMatchObject({ ok: false, problem: 'You have other changes in “unix.txt”.' });
    await test.remove('unix.txt');
    expect(await test.plan(request)).toMatchObject({ ok: false, problem: 'You have other changes in “unix.txt”.' });
    await test.git('checkout', '--', 'unix.txt');
    await test.write('unix.txt', 'staged\n');
    await test.git('add', 'unix.txt');
    expect(await test.plan(request)).toMatchObject({ ok: false, problem: 'You have staged changes.' });
  });

  it('refuses when the project says to leave line endings alone', async () => {
    const test = await mixed();
    await test.commitFile('.gitattributes', '* -text\n');
    expect(await test.plan(request)).toMatchObject({ ok: false, problem: expect.stringContaining('leave all line endings alone') });
  });

  it('refuses a rules file that it can’t change', async () => {
    const test = await mixed();
    await test.commitFile('.gitattributes', '\ufeff*.txt text\n'.split('').join('\0'));
    expect(await test.plan(request)).toMatchObject({ ok: false, problem: expect.stringContaining('can’t add a line') });
  });
});
