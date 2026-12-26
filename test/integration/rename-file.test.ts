import { chmod, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';
import { roundTrip } from '../helpers/roundTrip';

const rename = (path: string, to: string): OperationRequest => ({ type: 'renameFile', path, to });
const names = async (test: TestRepo, folder = '.') => (await readdir(join(test.root, folder))).filter((name) => name !== '.git').sort();

async function project() {
  const test = await TestRepo.create();
  await test.write('src/one.ts', 'one\n');
  await test.write('src/deep/two.ts', 'two\n');
  await test.write('[a].txt', 'a\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Files');
  return test;
}

describe('renaming', () => {
  it.each([
    ['README.md', 'docs.md'],
    ['README.md', 'ReadMe.md'],
    ['README.md', 'src/README.md'],
    ['src/one.ts', 'src/ONE.ts'],
    ['src', 'lib'],
    ['src', 'SRC'],
    ['src/deep', 'src/Deep'],
    ['[a].txt', '-b c ü.txt'],
  ])('%s to %s can be undone and redone', async (path, to) => {
    const test = await project();
    const listed = async () => [await names(test), await names(test, 'src').catch(() => []), await names(test, 'lib').catch(() => [])];
    const before = await listed();
    await roundTrip(test, rename(path, to));
    const tracked = (await test.git('ls-files', '-z')).split('\0');
    expect(tracked.some((name) => name === to || name.startsWith(`${to}/`))).toBe(true);
    expect(tracked.some((name) => name === path || name.startsWith(`${path}/`))).toBe(false);
    const folder = to.includes('/') ? to.slice(0, to.lastIndexOf('/')) : '.';
    expect(await names(test, folder)).toContain(to.slice(to.lastIndexOf('/') + 1));
    expect(await test.git('status', '--porcelain', '-z')).not.toMatch(/\?\?|^.[MD]/m);
    const planned = await test.plan({ type: 'undo' });
    expect(planned).toMatchObject({ ok: true, plan: { risk: 'safe', warnings: [] } });
    await test.performOk({ type: 'undo' });
    expect(await listed()).toEqual(before);
  });

  it('keeps edits, staged or not, and new files in the folder', async () => {
    const test = await project();
    await test.write('src/one.ts', 'staged\n');
    await test.git('add', '--all');
    await test.write('src/one.ts', 'edited\n');
    await test.write('src/new.ts', 'new\n');
    await roundTrip(test, rename('src', 'lib'));
    expect(await test.read('lib/one.ts')).toBe('edited\n');
    expect(await test.read('lib/new.ts')).toBe('new\n');
    expect(await test.git('show', ':lib/one.ts')).toBe('staged');
  });

  it('takes ignored files along, and says that undo doesn’t', async () => {
    const test = await project();
    await test.commitFile('.gitignore', 'cache\n');
    await test.write('src/cache/x', 'x\n');
    expect(await test.plan(rename('src', 'lib'))).toMatchObject({ ok: true, plan: { warnings: [expect.stringContaining('Undo leaves those')] } });
    await test.performOk(rename('src', 'lib'));
    expect(await test.read('lib/cache/x')).toBe('x\n');
    await test.performOk({ type: 'undo' });
    expect(await test.read('lib/cache/x')).toBe('x\n');
    expect(await test.read('src/one.ts')).toBe('one\n');
  });

  it('finds a name typed in other letters where the disk does too', async () => {
    const test = await project();
    const ignoresCase = (await test.git('config', '--type=bool', 'core.ignorecase').catch(() => 'false')) === 'true';
    const planned = await test.plan(rename('readme.MD', 'docs.md'));
    if (ignoresCase) expect(planned).toMatchObject({ ok: true, plan: { steps: [{ args: ['mv', '--', 'README.md', 'docs.md'] }] } });
    else expect(planned).toMatchObject({ ok: false });
  });

  it('refuses what can’t work', async () => {
    const test = await project();
    await test.write('new.txt', 'new\n');
    const problems: [string, string, string][] = [
      ['README.md', 'README.md', 'already has'],
      ['README.md', '[a].txt', 'already exists'],
      ['README.md', 'new.txt', 'already exists'],
      ['README.md', 'src', 'already exists'],
      ['README.md', 'nowhere/README.md', 'no folder “nowhere”'],
      ['README.md', '../README.md', 'from the top'],
      ['README.md', '.git/x', 'Git doesn’t keep'],
      ['README.md', ' ', 'Enter the name'],
      ['new.txt', 'newer.txt', 'doesn’t track'],
      ['src', 'src/inner', 'into itself'],
    ];
    for (const [path, to, problem] of problems) {
      expect(await test.plan(rename(path, to)), `${path} to ${to}`).toMatchObject({ ok: false, problem: expect.stringContaining(problem) });
    }
    await test.remove('README.md');
    expect(await test.plan(rename('README.md', 'docs.md'))).toMatchObject({ ok: false, problem: expect.stringContaining('is deleted') });
  });
});

describe('marking a file as a program', () => {
  const mark = (runnable: boolean, path = 'run [1].sh'): OperationRequest => ({ type: 'setRunnable', path, runnable });
  const mode = async (test: TestRepo) => (await test.git('ls-files', '--stage', '--', ':(literal)run [1].sh')).slice(0, 6);

  it('can be done, taken back and undone', async () => {
    const test = await TestRepo.create();
    await test.commitFile('run [1].sh', '#!/bin/sh\n');
    await roundTrip(test, mark(true));
    expect(await mode(test)).toBe('100755');
    expect(await test.git('status', '--porcelain')).toBe('M  "run [1].sh"');
    if (process.platform !== 'win32') expect((await stat(join(test.root, 'run [1].sh'))).mode & 0o111).not.toBe(0);
    expect(await test.plan(mark(true))).toMatchObject({ ok: false });
    await roundTrip(test, mark(false));
    expect(await mode(test)).toBe('100644');
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('says that it stages changes too', async () => {
    const test = await TestRepo.create();
    await test.commitFile('run [1].sh', '#!/bin/sh\n');
    await test.write('run [1].sh', '#!/bin/sh\necho\n');
    expect(await test.plan(mark(true))).toMatchObject({ ok: true, plan: { warnings: ['This also stages your changes in the file.'] } });
    await roundTrip(test, mark(true));
    expect(await test.git('status', '--porcelain')).toBe('M  "run [1].sh"');
  });

  it('refuses folders, new files and links', async () => {
    const test = await project();
    await test.write('new.sh', 'x\n');
    const link = await test.git('hash-object', '-w', 'README.md');
    await test.git('update-index', '--add', '--cacheinfo', `120000,${link},link`);
    expect(await test.plan(mark(true, 'src'))).toMatchObject({ ok: false, problem: 'That’s a folder.' });
    expect(await test.plan(mark(true, 'new.sh'))).toMatchObject({ ok: false, problem: expect.stringContaining('doesn’t track') });
    expect(await test.plan(mark(true, 'link'))).toMatchObject({ ok: false, problem: 'Only files can run.' });
    await chmod(join(test.root, 'README.md'), 0o644);
    expect(await test.plan(mark(false, 'README.md'))).toMatchObject({ ok: false });
  });
});
