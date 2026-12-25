import { describe, expect, it } from 'vitest';
import { projectFolders, readFolders } from '../../src/core/git/folders';
import { gitSupports } from '../helpers/gitVersion';
import { sparseRepo } from '../helpers/special';
import { TestRepo } from '../helpers/testRepo';

const show = (...folders: string[]) => ({ type: 'showFolders', folders }) as const;

async function wideRepo() {
  const test = await TestRepo.create();
  for (const path of ['app/main.txt', 'app/deep/more.txt', 'docs/guide.txt', 'größe & co/ü.txt']) await test.write(path, `${path}\n`);
  await test.write('.gitignore', '*.local\nbuild/\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Add folders');
  return test;
}

describe('showing only some folders', () => {
  it('lists the folders, hides the others, and shows them again', async () => {
    const test = await wideRepo();
    const available = ['app', 'app/deep', 'docs', 'größe & co'];
    expect(await readFolders(test.repo)).toEqual({ active: false, ownPatterns: false, chosen: [], available });
    await test.performOk(show('app/deep', 'größe & co'));
    expect(await test.read('docs/guide.txt')).toBeNull();
    expect(await test.read('app/main.txt')).toBe('app/main.txt\n');
    expect(await test.read('größe & co/ü.txt')).toBe('größe & co/ü.txt\n');
    expect(await test.read('README.md')).toBe('hello\n');
    expect(await readFolders(test.repo)).toEqual({ active: true, ownPatterns: false, chosen: ['app/deep', 'größe & co'], available });
    expect((await test.service.state()).sparse).toBe(true);
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(await test.plan(show('größe & co', 'app/deep'))).toMatchObject({ ok: false });

    await test.performOk({ type: 'showAllFolders' });
    expect(await test.read('docs/guide.txt')).toBe('docs/guide.txt\n');
    expect((await test.service.state()).sparse).toBe(false);
    expect(await test.plan({ type: 'showAllFolders' })).toMatchObject({ ok: false });
  });

  it('changes the choice', async () => {
    const test = await sparseRepo();
    await test.performOk(show('docs', 'media'));
    expect(await test.read('app/main.txt')).toBeNull();
    expect(await test.read('media/raw/a.txt')).toBe('media/raw/a.txt\n');
  });

  it('names exactly the ignored files that Git deletes', async () => {
    const test = await wideRepo();
    const ignored = ['docs/settings.local', 'app/deep/x.local', 'app/keep.local', 'top.local', 'build/out.txt', 'docs/build/out.txt'];
    for (const path of ignored) await test.write(path, 'x\n');
    const planned = await test.plan(show('app'));
    expect(planned).toMatchObject({ plan: { risk: 'danger' } });
    const listed = (planned.ok && planned.plan.files?.paths) as string[];
    await test.perform(show('app'));
    const gone: string[] = [];
    for (const path of ignored) if ((await test.read(path)) === null) gone.push(path);
    // Older versions leave ignored files where they are, so the warning is only too careful there.
    if (!gitSupports(2, 34)) return;
    expect(listed.map((path) => path.replace(/\/$/, '')).sort()).toEqual(
      gone.map((path) => path.replace('docs/build/out.txt', 'docs/build')).sort(),
    );
    expect(gone).toContain('docs/settings.local');
  });

  it('keeps files you changed, and says so', async () => {
    const test = await wideRepo();
    await test.write('docs/guide.txt', 'edited\n');
    await test.write('docs/new.txt', 'new\n');
    expect(await test.plan(show('app'))).toMatchObject({ plan: { warnings: [expect.stringContaining('2 files')] } });
    if (gitSupports(2, 27)) await test.performOk(show('app'));
    else expect(await test.perform(show('app'))).toMatchObject({ status: 'failed', suggestion: expect.stringContaining('stash') });
    expect(await test.read('docs/guide.txt')).toBe('edited\n');
    expect(await test.read('docs/new.txt')).toBe('new\n');
  });

  it('leaves patterns alone that someone wrote by hand', async () => {
    const test = await wideRepo();
    await test.git('sparse-checkout', 'set', '--no-cone', '/*', '!/docs/');
    expect(await readFolders(test.repo)).toMatchObject({ active: true, ownPatterns: true, chosen: [] });
    expect(await test.plan(show('app'))).toMatchObject({ ok: false });
    await test.performOk({ type: 'showAllFolders' });
    expect(await test.read('docs/guide.txt')).toBe('docs/guide.txt\n');
  });

  it('works without commits or folders', async () => {
    const test = await TestRepo.create({ commit: false });
    expect(await projectFolders(test.repo)).toEqual([]);
    expect(await test.plan(show('app'))).toMatchObject({ ok: false });
  });
});
