import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hookFile, readHooks } from '../../src/core/git/hooks';
import { TestRepo } from '../helpers/testRepo';

const commit = { type: 'commit', message: 'Work', amend: false, all: true } as const;
const add = (command: string, name: 'pre-commit' | 'pre-push' = 'pre-commit') => ({ type: 'addHook', name, command }) as const;

async function withHook(test: TestRepo, name: string, script: string) {
  const file = join(test.root, '.git/hooks', name);
  await mkdir(join(test.root, '.git/hooks'), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

describe('checks', () => {
  it('stop a commit and say why, until they’re skipped or turned off', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'changed\n');
    await test.performOk(add('printf "\\033[31m2 tests failed\\033[0m\\n" >&2; exit 1'));
    const before = await test.fingerprint();
    const failed = await test.perform(commit);
    expect(failed).toMatchObject({ status: 'failed', message: expect.stringContaining('check'), output: '2 tests failed' });
    expect(await test.fingerprint()).toBe(before);

    // With the files still staged, the next commit would leave out the fix.
    expect((await test.service.state()).staged).toEqual([]);
    await test.performOk({ ...commit, skipHooks: true });
    await test.performOk({ type: 'toggleHook', name: 'pre-commit', enabled: false });
    expect(await readHooks(test.repo)).toMatchObject({ items: [{ name: 'pre-commit', enabled: false }] });
    await test.write('README.md', 'again\n');
    await test.performOk(commit);

    await test.performOk({ type: 'toggleHook', name: 'pre-commit', enabled: true });
    await test.write('README.md', 'and again\n');
    expect(await test.perform(commit)).toMatchObject({ status: 'failed' });
  });

  it.skipIf(process.platform === 'win32')('that link to a script in the project count too', async () => {
    const test = await TestRepo.create();
    await test.write('scripts/check.sh', '#!/bin/sh\nexit 1\n');
    await chmod(join(test.root, 'scripts/check.sh'), 0o755);
    await mkdir(join(test.root, '.git/hooks'), { recursive: true });
    await symlink('../../scripts/check.sh', join(test.root, '.git/hooks/pre-commit'));
    expect(await readHooks(test.repo)).toMatchObject({ items: [{ name: 'pre-commit', enabled: true }] });
    await test.performOk({ type: 'toggleHook', name: 'pre-commit', enabled: false });
    await test.performOk(commit);
    expect(await test.plan({ type: 'toggleHook', name: 'pre-commit', enabled: true })).toMatchObject({ plan: { content: expect.stringContaining('exit 1') } });
    await test.performOk({ type: 'toggleHook', name: 'pre-commit', enabled: true });
    await test.write('README.md', 'changed\n');
    expect(await test.perform(commit)).toMatchObject({ status: 'failed' });
  });

  it('never replace one that was turned off before', async () => {
    const test = await TestRepo.create();
    await withHook(test, 'pre-commit', 'echo new');
    await withHook(test, 'pre-commit.disabled', 'echo old');
    expect(await test.perform({ type: 'toggleHook', name: 'pre-commit', enabled: false })).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('already a file named “pre-commit.disabled”'),
    });
    expect(await test.read('.git/hooks/pre-commit.disabled')).toContain('echo old');
    expect(await test.read('.git/hooks/pre-commit')).toContain('echo new');
  });

  it('show what they run before they’re turned on, but not all of a large file', async () => {
    const test = await TestRepo.create();
    const on = { type: 'toggleHook', name: 'pre-commit', enabled: true } as const;
    await withHook(test, 'pre-commit.disabled', 'echo short');
    expect(await test.plan(on)).toMatchObject({ needsConfirm: true, plan: { content: '#!/bin/sh\necho short\n' } });
    await withHook(test, 'pre-commit.disabled', `echo long ${'x'.repeat(20_000)}`);
    expect(await test.plan(on)).toMatchObject({ plan: { content: expect.stringContaining('too long to show') } });
    await writeFile(join(test.root, '.git/hooks/pre-commit.disabled'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1]));
    expect(await test.plan(on)).toMatchObject({ plan: { content: expect.stringContaining('is a program') } });
  });

  it('let a commit through when they pass', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'changed\n');
    await test.performOk(add('echo it runs > ran.txt'));
    await test.performOk(commit);
    expect(await test.read('ran.txt')).toBe('it runs\n');
  });

  it('stop a push', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.commitFile('a.txt', 'a\n');
    await local.performOk(add('echo not today; exit 1', 'pre-push'));
    const before = await remote.git('rev-parse', 'main');
    expect(await local.perform({ type: 'push', force: false })).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('push'),
      output: expect.stringContaining('not today'),
    });
    expect(await remote.git('rev-parse', 'main')).toBe(before);
  });

  it('aren’t blamed for other problems', async () => {
    const { local } = await TestRepo.withRemote();
    await local.commitFile('a.txt', 'a\n');
    await local.performOk(add('true', 'pre-push'));
    await local.git('remote', 'set-url', 'origin', join(local.root, 'nowhere'));
    const failed = await local.perform({ type: 'push', force: false });
    expect(failed).toMatchObject({ status: 'failed' });
    expect(failed).not.toHaveProperty('output');
  });

  it('say so when a check gives no reason', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'changed\n');
    await withHook(test, 'commit-msg', 'exit 1');
    const failed = await test.perform(commit);
    expect(failed).toMatchObject({ status: 'failed', message: expect.stringContaining('check') });
    expect(failed).not.toHaveProperty('output');
  });

  it('never replace an existing one', async () => {
    const test = await TestRepo.create();
    await withHook(test, 'pre-commit', 'echo mine');
    expect(await test.plan(add('npm test'))).toMatchObject({ ok: false });
    await test.performOk({ type: 'toggleHook', name: 'pre-commit', enabled: false });
    expect(await test.plan(add('npm test'))).toMatchObject({ ok: false });
  });

  it('are listed with their file, and without examples', async () => {
    const test = await TestRepo.create();
    await withHook(test, 'pre-commit.sample', 'exit 1');
    await withHook(test, 'my-notes', 'exit 1');
    await withHook(test, 'post-merge', 'git lfs post-merge "$@"');
    await withHook(test, 'pre-rebase.disabled', 'exit 0');
    const { items, shared } = await readHooks(test.repo);
    expect(items).toEqual([
      { name: 'post-merge', enabled: true, lfs: true },
      { name: 'pre-rebase', enabled: false, lfs: false },
    ]);
    expect(shared).toBe(false);
    expect(await hookFile(test.repo, 'post-merge')).toBe(join(test.root, '.git/hooks/post-merge'));
    expect(await hookFile(test.repo, 'pre-rebase')).toBe(join(test.root, '.git/hooks/pre-rebase.disabled'));
    expect(await hookFile(test.repo, 'my-notes')).toBeNull();
    expect(await test.plan({ type: 'toggleHook', name: 'post-merge', enabled: false })).toMatchObject({ ok: false });
  });

  it('that the project keeps in its own folder stay as they are', async () => {
    const test = await TestRepo.create();
    // Husky’s own folder has generated files, and the ones people edit are next to it.
    await test.write('.husky/_/pre-commit', '#!/bin/sh\n');
    await test.write('.husky/pre-commit', 'npm test\n');
    await chmod(join(test.root, '.husky/pre-commit'), 0o755);
    await test.git('config', 'core.hooksPath', '.husky/_');
    const { folder, shared, items } = await readHooks(test.repo);
    expect([folder.endsWith('/.husky'), shared]).toEqual([true, true]);
    expect(items.map((item) => item.name)).toEqual(['pre-commit']);
    expect(await test.plan(add('x', 'pre-push'))).toMatchObject({ ok: false });
    expect(await test.plan({ type: 'toggleHook', name: 'pre-commit', enabled: false })).toMatchObject({ ok: false });
  });
});
