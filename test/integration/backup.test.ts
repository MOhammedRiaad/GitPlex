import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { backupName, openBackup, saveBackup } from '../../src/core/git/backup';
import { TestRepo, temporaryFolder } from '../helpers/testRepo';

const refs = (test: TestRepo) => test.git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags');

async function saved(test: TestRepo, name = 'project-2026-01-02.bundle') {
  const folder = await temporaryFolder();
  const file = join(folder, name);
  return { folder, file, note: await saveBackup(test.repo, file) };
}

describe('a backup', () => {
  it('brings back every branch and tag, with the files', async () => {
    const test = await TestRepo.create();
    await test.commitFile('ünï cödé.txt', 'a\r\nb\n');
    await test.git('tag', '-a', 'v1', '-m', 'One');
    await test.git('switch', '--quiet', '--create', 'side/branch');
    await test.commitFile('side', 'side\n');
    const { file, folder, note } = await saved(test);
    expect(note).toBeNull();
    const path = await openBackup(test.runner, file, folder);
    expect(path).toBe(join(folder, 'project'));
    const copy = await TestRepo.at(path);
    expect(await refs(copy)).toBe(await refs(test));
    expect(await copy.git('branch', '--show-current')).toBe('side/branch');
    expect(await copy.git('status', '--porcelain')).toBe('');
    expect(await copy.read('side')).toBe('side\n');
    expect(await copy.git('remote')).toBe('');
    expect(await readdir(folder)).toEqual(['project', 'project-2026-01-02.bundle'].sort());
  });

  it('leaves out restore points, and says what else isn’t in it', async () => {
    const test = await TestRepo.create();
    await test.write('secret', 'secret\n');
    await test.performOk({ type: 'discard', paths: ['secret'] });
    await test.write('README.md', 'stashed\n');
    await test.performOk({ type: 'stash', message: '', untracked: true });
    await test.write('README.md', 'changed\n');
    const { file, folder, note } = await saved(test);
    expect(note).toBe('It doesn’t have changes you haven’t committed or stashes.');
    const copy = await TestRepo.at(await openBackup(test.runner, file, folder));
    expect(await copy.git('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  });

  it('keeps a version without a branch', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '--detach');
    const oid = await test.commitFile('a', 'a\n');
    const { file, folder } = await saved(test);
    const copy = await TestRepo.at(await openBackup(test.runner, file, folder));
    expect(await copy.git('rev-parse', 'HEAD', 'main')).toBe(`${oid}\n${await test.git('rev-parse', 'main')}`);
    expect(await copy.git('branch', '--show-current')).toBe('');
    expect(await copy.read('a')).toBe('a\n');
  });

  it('gets a new folder each time, and never touches one that’s there', async () => {
    const test = await TestRepo.create();
    const { file, folder } = await saved(test, 'My project.bundle');
    await mkdir(join(folder, 'My project'));
    await writeFile(join(folder, 'My project', 'mine'), 'mine');
    expect(await openBackup(test.runner, file, folder)).toBe(join(folder, 'My project-2'));
    expect(await openBackup(test.runner, file, folder)).toBe(join(folder, 'My project-3'));
    expect(await readdir(join(folder, 'My project'))).toEqual(['mine']);
  });

  it('refuses other files, and cleans up', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', 'a\n');
    const folder = await temporaryFolder();
    await writeFile(join(folder, 'photo.bundle'), 'not a bundle');
    await expect(openBackup(test.runner, join(folder, 'photo.bundle'), folder)).rejects.toThrow('“photo.bundle” isn’t a backup from Git.');
    await test.git('bundle', 'create', join(folder, 'part.bundle'), 'main', '^main~1');
    await expect(openBackup(test.runner, join(folder, 'part.bundle'), folder)).rejects.toThrow('only has the newest commits');
    expect(await readdir(folder)).toEqual(['part.bundle', 'photo.bundle']);
  });

  it('isn’t made of nothing, or of a part of the history', async () => {
    const empty = await TestRepo.create({ commit: false });
    const folder = await temporaryFolder();
    await expect(saveBackup(empty.repo, join(folder, 'x.bundle'))).rejects.toThrow('nothing to save yet');
    const source = await TestRepo.create();
    await source.commitFile('a', 'a\n');
    await empty.runner.run(folder, ['clone', '--quiet', '--depth=1', `file://${source.root.replaceAll('\\', '/')}`, 'shallow']);
    const shallow = await TestRepo.at(join(folder, 'shallow'));
    await expect(saveBackup(shallow.repo, join(folder, 'x.bundle'))).rejects.toThrow('Get the full history first.');
    expect(await readdir(folder)).toEqual(['shallow']);
  });

  it('leaves nothing behind when it’s cancelled, and keeps the older file', async () => {
    const test = await TestRepo.create();
    const { file, folder } = await saved(test);
    const stop = AbortSignal.abort();
    await expect(saveBackup(test.repo, file, stop)).rejects.toMatchObject({ kind: 'cancelled' });
    await expect(openBackup(test.runner, file, folder, stop)).rejects.toMatchObject({ kind: 'cancelled' });
    expect(await readdir(folder)).toEqual(['project-2026-01-02.bundle']);
  });

  it('has a name that works everywhere', () => {
    expect(backupName('My: project/ü', new Date(2026, 0, 5))).toBe('My-project-ü-2026-01-05.bundle');
  });
});
