import { execFile } from 'node:child_process';
import { mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ignoreChoices } from '../../src/shared/ignoreChoices';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';
import { repoWithSubmodule } from '../helpers/special';

const ignore = (path: string, choice = 0, shared = true) => ({ type: 'ignore' as const, path, pattern: ignoreChoices(path)[choice]!.pattern, shared });
const newFiles = async (test: TestRepo) => (await test.service.state()).unstaged.filter((file) => file.kind === 'untracked').map((file) => file.path);

describe('ignoring new files', () => {
  it('adds a rule, and undo takes it away without touching the files', async () => {
    const test = await TestRepo.create();
    await test.write('logs/a.log', 'a\n');
    await test.write('b.log', 'b\n');
    const before = await test.fingerprint();
    expect(await test.plan(ignore('logs/a.log', 1))).toMatchObject({
      ok: true,
      plan: { risk: 'safe', steps: [], warnings: [], files: { heading: 'New files that Git ignores then', paths: ['b.log', 'logs/a.log'] } },
    });
    await test.performOk(ignore('logs/a.log', 1));
    expect(await test.read('.gitignore')).toBe('*.log\n');
    expect(await newFiles(test)).toEqual(['.gitignore']);
    const after = await test.fingerprint();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
    expect(await test.read('logs/a.log')).toBe('a\n');
    // Newly ignored untracked files must not be copied into .git/objects by restore points.
    const secretBlob = await test.git('hash-object', 'logs/a.log');
    const allObjects = await test.git('rev-list', '--objects', '--all');
    expect(allObjects).not.toContain(secretBlob);
  });

  it('adds a rule for a file that another rule takes out again', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', '*.log\n!keep.log\n');
    await test.write('keep.log', 'k\n');
    const request = { type: 'ignore', path: 'keep.log', pattern: '/keep.log', shared: true } as const;
    await test.performOk(request);
    expect(await test.read('.gitignore')).toBe('*.log\n!keep.log\n/keep.log\n');
    expect((await test.service.state()).unstaged.map(({ path }) => path)).toEqual(['.gitignore']);
  });

  it('adds a rule for everyone when only this computer has one', async () => {
    const test = await TestRepo.create();
    await test.write('a.tmp', 'a\n');
    await test.performOk({ type: 'ignore', path: 'a.tmp', pattern: '/a.tmp', shared: false });
    await test.performOk({ type: 'ignore', path: 'a.tmp', pattern: '/a.tmp', shared: true });
    expect(await test.read('.gitignore')).toBe('/a.tmp\n');
  });

  it('keeps what the list already has', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', 'dist\r\n*.tmp');
    await test.write('.env', 'x\n');
    await test.performOk(ignore('.env'));
    expect(await test.read('.gitignore')).toBe('dist\r\n*.tmp\r\n/.env\r\n');
    expect(await newFiles(test)).toEqual([]);
    expect(await test.plan(ignore('.env'))).toEqual({ ok: false, problem: 'Git already ignores “.env”.' });
  });

  it('can stay on this computer', async () => {
    const test = await TestRepo.create();
    await test.write('notes.txt', 'mine\n');
    await rm(join(test.root, '.git/info'), { recursive: true, force: true });
    expect(await test.plan(ignore('notes.txt', 0, false))).toMatchObject({ plan: { undo: { available: false, note: expect.stringMatching(/\/\.git\/info\/exclude\.$/) } } });
    const { undoable } = await test.performOk(ignore('notes.txt', 0, false));
    expect(undoable).toBe(false);
    expect(await test.read('.git/info/exclude')).toBe('/notes.txt\n');
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('works for a whole folder', async () => {
    const test = await TestRepo.create();
    await test.write('app/modules/x/index.js', '1\n');
    await test.write('modules/y.js', '2\n');
    await test.performOk(ignore('app/modules/', 1));
    expect(await newFiles(test)).toEqual(['.gitignore']);
  });

  it('refuses lists that Git can’t read', async () => {
    const test = await TestRepo.create();
    await test.write('a', '1\n');
    await test.write('.gitignore', Buffer.from('\ufeffdist\r\n', 'utf16le'));
    expect(await test.plan(ignore('a'))).toMatchObject({ ok: false, problem: expect.stringContaining('UTF-16') });
    await test.remove('.gitignore');
    await mkdir(join(test.root, '.gitignore'));
    expect(await test.plan(ignore('a'))).toMatchObject({ ok: false, problem: expect.stringContaining('link or a folder') });
  });

  it.skipIf(process.platform === 'win32')('doesn’t write through a link', async () => {
    const test = await TestRepo.create();
    await test.write('a', '1\n');
    await symlink('README.md', join(test.root, '.gitignore'));
    expect(await test.plan(ignore('a'))).toMatchObject({ ok: false, problem: expect.stringContaining('link or a folder') });
  });

  it('refuses files Git needs, other patterns, and files in a repository inside this one', async () => {
    const test = await TestRepo.create();
    await test.write('.gitignore', '\n');
    expect(await test.plan(ignore('.gitignore'))).toMatchObject({ ok: false, problem: 'Git needs that file itself.' });
    expect(await test.plan({ ...ignore('a'), pattern: '*' })).toMatchObject({ ok: false });
    const { test: project } = await repoWithSubmodule();
    for (const path of ['libs/library', 'libs/library/file.txt', 'libs/library/']) {
      expect(await project.plan(ignore(path))).toMatchObject({ ok: false, problem: expect.stringContaining('repository of its own') });
    }
  });
});

describe('stopping to track files', () => {
  async function committed(content = 'PASSWORD=1\n') {
    const test = await TestRepo.create();
    await test.commitFile('config/.env', content);
    return test;
  }

  it('leaves them on the disk, also after undo, redo and edits in between', async () => {
    const test = await committed();
    const before = await test.fingerprint();
    const planned = await test.plan(ignore('config/.env'));
    expect(planned).toMatchObject({
      plan: { risk: 'caution', warnings: [expect.stringContaining('Git deletes their copy'), expect.stringContaining('change that password')], files: { paths: ['config/.env'] } },
    });
    await test.performOk(ignore('config/.env'));
    expect(await test.git('status', '--porcelain')).toBe('A  .gitignore\nD  config/.env');
    expect(await test.read('config/.env')).toBe('PASSWORD=1\n');
    const after = await test.fingerprint();

    expect(await test.plan({ type: 'undo' })).toMatchObject({ plan: { risk: 'safe', warnings: [], files: { paths: ['.gitignore'] } } });
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);

    await test.write('config/.env', 'PASSWORD=2\n');
    await test.performOk({ type: 'undo' });
    expect(await test.read('config/.env')).toBe('PASSWORD=2\n');
    expect(await test.git('status', '--porcelain')).toBe(' M config/.env');
    await test.performOk({ type: 'redo' });
    expect(await test.read('config/.env')).toBe('PASSWORD=2\n');
    await test.performOk({ type: 'undo' });
    expect(await test.read('config/.env')).toBe('PASSWORD=2\n');
  });

  it('keeps files that are too large for restore points', async () => {
    const large = 'x'.repeat(MAX_FILE_SIZE + 1);
    const test = await committed(large);
    await test.performOk(ignore('config/.env'));
    for (const type of ['undo', 'redo', 'undo'] as const) {
      expect(await test.plan({ type })).toMatchObject({ plan: { risk: 'safe' } });
      await test.performOk({ type });
      expect(await test.read('config/.env')).toBe(large);
    }
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('works when the rule was there but the file was committed anyway', async () => {
    const test = await committed();
    await test.commitFile('.gitignore', '.env\n');
    await test.performOk(ignore('config/.env'));
    expect(await test.read('.gitignore')).toBe('.env\n');
    expect(await test.git('status', '--porcelain')).toBe('D  config/.env');
    expect(await test.read('config/.env')).toBe('PASSWORD=1\n');
  });

  it('only stops tracking the file it’s about', async () => {
    const test = await committed();
    await test.commitFile('other/.env', '1\n');
    expect(await test.plan(ignore('config/.env', 1))).toMatchObject({
      plan: { files: { paths: ['config/.env'] }, warnings: expect.arrayContaining([expect.stringContaining('1 file that fits this rule stays')]) },
    });
    await test.performOk(ignore('config/.env', 1));
    expect(await test.git('ls-files')).toBe('.gitignore\nREADME.md\nother/.env');
  });

  it('handles edits, staged edits and files that were never committed', async () => {
    const test = await committed();
    await test.write('config/.env', 'staged\n');
    await test.git('add', '--all');
    await test.write('config/.env', 'edited\n');
    await test.write('config/new', 'staged\n');
    await test.git('add', 'config/new');
    await test.write('config/new', 'edited\n');
    const before = await test.fingerprint();
    await test.performOk(ignore('config/'));
    expect(await test.git('ls-files')).toBe('.gitignore\nREADME.md');
    expect([await test.read('config/.env'), await test.read('config/new')]).toEqual(['edited\n', 'edited\n']);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('calls it what it is for a file that was only staged', async () => {
    const test = await TestRepo.create();
    await test.write('[a].txt', '1\n');
    await test.write('a.txt', '1\n');
    await test.git('add', '--all');
    expect(await test.plan(ignore('[a].txt'))).toMatchObject({ plan: { risk: 'safe', warnings: [], summary: expect.stringContaining('Unstages the file') } });
    await test.performOk(ignore('[a].txt'));
    expect(await test.git('ls-files')).toBe('.gitignore\nREADME.md\na.txt');
  });

  it('doesn’t mix with other edits of the list, and needs a rule for everyone', async () => {
    const test = await committed();
    expect(await test.plan(ignore('config/.env', 0, false))).toMatchObject({ ok: false, problem: expect.stringContaining('no effect') });
    await test.write('.gitignore', 'dist\n');
    expect(await test.plan(ignore('config/.env'))).toMatchObject({ ok: false, problem: expect.stringContaining('aren’t staged') });
  });
});

it('describes exactly the files that Git ignores then', async () => {
  // Windows doesn’t allow all of these in names.
  const characters = process.platform === 'win32' ? ['a', 'b', '.', '#', '!', '[', ']', ' ', '-', 'é'] : ['a', 'b', '.', '#', '!', '[', ']', ' ', '-', 'é', '*', '?', '\\'];
  const name = fc.string({ unit: fc.constantFrom(...characters), minLength: 1, maxLength: 4 }).filter((value) => !/^\.+$/.test(value) && (process.platform !== 'win32' || !/[. ]$/.test(value)));
  const path = fc.array(name, { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/'));
  const test = await TestRepo.create({ commit: false });
  // Files that don’t exist are fine for this question, so no folder has to be set up.
  const ignored = (paths: string[]) =>
    new Promise<string[]>((resolve, reject) => {
      const child = execFile('git', ['check-ignore', '--no-index', '-z', '--stdin'], { cwd: test.root, windowsHide: true }, (error, stdout) =>
        error && error.code !== 1 ? reject(error) : resolve(stdout.split('\0').filter(Boolean)),
      );
      child.stdin!.end(paths.map((file) => `${file}\0`).join(''));
    });
  await test.git('config', 'core.ignoreCase', 'false');
  await fc.assert(
    fc.asyncProperty(path, fc.array(path, { minLength: 1, maxLength: 8 }), fc.nat(), fc.boolean(), async (chosen, others, pick, folder) => {
      const choices = ignoreChoices(folder ? `${chosen}/` : chosen);
      const { pattern, matches } = choices[pick % choices.length]!;
      await test.write('.gitignore', `${pattern}\n`);
      const parts = chosen.split('/');
      const files = [...new Set([folder ? `${chosen}/x` : chosen, ...others, ...others.map((other) => `${parts[0]}/${other}`), ...others.map((other) => `${other}/${parts.at(-1)}`)])];
      expect(await ignored(files)).toEqual(files.filter(matches));
    }),
    { numRuns: 60 },
  );
}, 60_000);
