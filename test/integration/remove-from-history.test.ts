import { describe, expect, it } from 'vitest';
import { everyName, leaked, remove, SECRET, subjects } from '../helpers/leaked';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('removing a file from the history', () => {
  it('takes it out of every branch and tag, and can be undone', async () => {
    const test = await leaked();
    const first = await test.git('rev-list', '--max-parents=0', 'HEAD');
    const app = await test.git('rev-parse', 'HEAD:app.txt');
    const plan = await test.plan(remove(SECRET));
    expect(plan).toMatchObject({
      ok: true,
      needsConfirm: true,
      plan: {
        risk: 'danger',
        commits: { total: 2, items: [{ subject: 'Only the password' }, { subject: 'Add the app' }] },
        files: { paths: ['main', 'side', 'v1 (tag)', 'v2 (tag)'] },
      },
    });
    await roundTrip(test, remove(SECRET));
    expect(await everyName(test)).toEqual(new Set(['README.md', 'app.txt', 'side.txt']));
    // The commit that had nothing else in it is gone, and what came before the file is still the same.
    expect((await subjects(test, 'main')).split('\n').sort()).toEqual(['Add the app', 'Change the app', 'Initial commit', 'Merge side', 'Side']);
    expect(await test.git('rev-list', '--max-parents=0', 'main')).toBe(first);
    expect(await test.git('rev-parse', 'HEAD:app.txt')).toBe(app);
    expect(await test.git('rev-parse', 'v1')).toBe(await test.git('rev-parse', 'side~1'));
    expect(await test.git('cat-file', '-t', 'v2')).toBe('tag');
    expect(await test.git('tag', '-l', '--format=%(contents)%(taggeremail)', 'v2')).toBe('Second\n\nversion\n<test@example.com>');
    expect(await test.git('rev-parse', 'v2^{commit}')).toBe(await test.git('rev-parse', 'v1'));
    // Your copy is still there, only not part of the project.
    expect(await test.read(SECRET)).toBe('two\n');
    expect(await test.git('status', '--porcelain', '-z', '--untracked-files=all')).toBe(`?? ${SECRET}\0`);
    expect(await test.git('for-each-ref', 'refs/worktree/gitplex-rebuild')).toBe('');
    await test.git('fsck', '--strict');
  });

  it('keeps messages, people and dates byte for byte', async () => {
    const test = await TestRepo.create();
    await test.commitFile('secret', '1\n');
    const env = { GIT_AUTHOR_NAME: 'Zoë', GIT_AUTHOR_EMAIL: 'zoe@x', GIT_AUTHOR_DATE: '1500000000 -0330', GIT_COMMITTER_NAME: "O'Neil", GIT_COMMITTER_DATE: '1600000000 +1245' };
    const commit = (message: Buffer, ...options: string[]) =>
      test.runner.run(test.root, [...options, 'commit', '--quiet', '--allow-empty', '--allow-empty-message', '--cleanup=verbatim', '--file=-'], { env, stdin: message });
    await commit(Buffer.from('# Not a comment\n\n\n  data 5\nfrom :1\n\n\n'));
    await commit(Buffer.from(''));
    await commit(Buffer.from('no line break at the end, 李'));
    await commit(Buffer.from('caf\xe9\n', 'latin1'), '-c', 'i18n.commitEncoding=ISO-8859-1');
    const raw = async () => {
      const oids = (await test.git('rev-list', '-4', 'HEAD')).split('\n');
      const texts = await Promise.all(oids.map((oid) => test.repo.readBuffer(['cat-file', 'commit', oid])));
      return texts.map((text) => text.toString('latin1').replace(/^(tree|parent) .*\n/gm, ''));
    };
    const before = await raw();
    expect(before[0]).toContain('encoding ISO-8859-1');
    await test.performOk(remove('secret'));
    expect(await raw()).toEqual(before);
    expect(await test.git('rev-list', '--count', 'HEAD')).toBe('5');
  });

  it('leaves your changes alone, staged ones too', async () => {
    const test = await leaked();
    await test.write('app.txt', 'staged\n');
    await test.git('add', 'app.txt');
    await test.write('app.txt', 'edited\n');
    await test.write(SECRET, 'half\n');
    await test.git('--literal-pathspecs', 'add', SECRET);
    await test.write(SECRET, 'mine\n');
    await test.write('new.txt', 'new\n');
    await roundTrip(test, remove(SECRET));
    expect(await test.git('show', ':app.txt')).toBe('staged');
    expect(await test.read('app.txt')).toBe('edited\n');
    expect(await test.read(SECRET)).toBe('mine\n');
  });

  it('can ignore it from then on', async () => {
    const test = await leaked();
    await test.write('.gitignore', '*.log');
    await roundTrip(test, remove(SECRET, true));
    expect(await test.read('.gitignore')).toBe('*.log\n/config/a \\[b] ü.env\n');
    expect(await test.git('status', '--porcelain')).toBe('?? .gitignore');
    await expect(test.perform(remove(SECRET, true))).rejects.toThrow('No commit has');
  });

  it('doesn’t add a rule that’s already there', async () => {
    const test = await leaked();
    await test.commitFile('.gitignore', '*.env\n');
    expect(await test.plan(remove(SECRET, true))).toMatchObject({ plan: { summary: expect.not.stringContaining('.gitignore') } });
    await test.performOk(remove(SECRET, true));
    expect(await test.read('.gitignore')).toBe('*.env\n');
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('removes a whole folder, and takes a path the way people write it', async () => {
    const test = await TestRepo.create();
    await test.write('build/deep/a.bin', 'a');
    await test.write('build/b.bin', 'b');
    await test.write('builder.txt', 'stays');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Everything');
    await test.git('rm', '--quiet', '-r', 'build');
    await test.git('commit', '--quiet', '-m', 'Remove the results');
    expect(await test.plan(remove(' .\\build\\deep\\..\\'))).toMatchObject({ ok: false, problem: expect.stringContaining('from the top') });
    expect(await test.plan(remove('.\\build\\', true))).toMatchObject({ plan: { title: 'Remove a folder from the history' } });
    await test.performOk(remove(' ./build/ ', true));
    expect(await everyName(test)).toEqual(new Set(['README.md', 'builder.txt']));
    expect(await subjects(test)).toBe('Everything\nInitial commit');
    expect(await test.read('.gitignore')).toBe('/build/\n');
  });

  it('works when the very first commit has it, and nothing else', async () => {
    const test = await TestRepo.create({ commit: false });
    await test.commitFile('secret', '1\n', 'First');
    await test.commitFile('app', '1\n', 'Second');
    await test.git('switch', '--quiet', '--orphan', 'other');
    await test.commitFile('secret', '2\n', 'Other first');
    await test.git('switch', '--quiet', 'main');
    await test.performOk(remove('secret'));
    expect(await subjects(test, 'main')).toBe('Second\nFirst');
    expect(await subjects(test, 'other')).toBe('Other first');
    expect(await everyName(test)).toEqual(new Set(['app']));
  });
});
