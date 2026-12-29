import { describe, expect, it } from 'vitest';
import { everyName, leaked, remove, SECRET, subjects } from '../helpers/leaked';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('removing a file from the history, with care', () => {
  it('works without a branch, and moves only what’s checked out', async () => {
    const test = await leaked();
    await test.git('switch', '--quiet', '--detach', 'side');
    await test.commitFile('more.txt', 'more\n', 'More');
    const main = await test.git('rev-parse', 'main');
    await roundTrip(test, remove(SECRET));
    expect(await test.git('log', '-1', '--format=%s', 'HEAD')).toBe('More');
    expect(await test.git('rev-parse', 'main')).not.toBe(main);
    expect(await test.git('branch', '--show-current')).toBe('');
    expect(await everyName(test)).not.toContain(SECRET);
  });

  it('takes a merge that brought nothing else down to one parent', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('secret', '1\n', 'Leak');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
    await test.performOk(remove('secret'));
    expect(await subjects(test)).toBe('Merge\nInitial commit');
    expect(await test.git('log', '-1', '--format=%P')).toBe(await test.git('rev-parse', 'side'));
  });

  it('finds a file that only a merge added, and one on a branch that was thrown away', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side', '1\n', 'Side');
    await test.commitFile('secret', '1\n', 'Leak');
    await test.git('rm', '--quiet', 'secret');
    await test.git('commit', '--quiet', '-m', 'Oops');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '--no-commit', 'side');
    await test.write('sneaky', '1\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Merge');
    await test.performOk(remove('sneaky'));
    await test.performOk(remove('secret'));
    expect(await everyName(test)).toEqual(new Set(['README.md', 'side']));
    expect(await subjects(test)).toBe('Merge\nSide\nInitial commit');
  });

  it('rebuilds tags of tags, and drops signatures that don’t fit anymore', async () => {
    const test = await leaked();
    await test.git('tag', '-a', 'outer', '-m', 'Outer', 'v2');
    const signed = `object ${await test.git('rev-parse', 'side')}\ntype commit\ntag signed\ntagger A <a@b> 1500000000 +0000\n\nRelease\n-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----\n`;
    const tag = (await test.runner.run(test.root, ['hash-object', '-t', 'tag', '-w', '--stdin'], { stdin: signed })).stdout.trim();
    await test.git('update-ref', 'refs/tags/signed', tag);
    // A tag can also name a file, which has no history.
    await test.git('tag', 'file', 'HEAD:README.md');
    await test.performOk(remove(SECRET));
    expect(await test.git('rev-parse', 'outer^{commit}')).toBe(await test.git('rev-parse', 'v1'));
    expect(await test.git('cat-file', 'tag', 'outer')).toContain('type tag');
    expect(await test.git('cat-file', 'tag', 'signed')).toBe(`object ${await test.git('rev-parse', 'side')}\ntype commit\ntag signed\ntagger A <a@b> 1500000000 +0000\n\nRelease`);
    expect(await everyName(test)).not.toContain(SECRET);
  });

  it('says when a stash or another folder keeps the file, and leaves both alone', async () => {
    const test = await TestRepo.create();
    await test.write('untracked.env', 'only in the stash\n');
    await test.git('stash', 'push', '--quiet', '--include-untracked', '-m', 'Before it');
    await test.commitFile('secret', 'a password\n', 'Leak');
    expect(JSON.stringify(await test.plan(remove('secret')))).not.toContain('stash still');
    await test.write('README.md', 'half done\n');
    // Doesn’t touch the file itself, but is made on a commit that has it.
    await test.git('stash', 'push', '--quiet', '-m', 'After it');
    const folder = `${test.root}-copy`;
    await test.git('worktree', 'add', '--quiet', '--detach', folder);
    try {
      const planned = await test.plan(remove('secret'));
      expect(planned).toMatchObject({
        plan: { warnings: expect.arrayContaining([expect.stringContaining('A stash still has it (“After it”)'), expect.stringContaining('is a folder of this project that is at a commit with this file')]) },
      });
      const [stash, there] = [await test.git('rev-parse', 'stash@{0}'), await test.git('-C', folder, 'rev-parse', 'HEAD')];
      await test.performOk(remove('secret'));
      expect(await test.git('rev-parse', 'stash@{0}')).toBe(stash);
      expect(await test.git('-C', folder, 'rev-parse', 'HEAD')).toBe(there);
      expect(await test.git('cat-file', '-p', 'stash@{0}:secret')).toBe('a password');
      expect(await test.plan(remove('secret'))).toMatchObject({ ok: false, problem: 'No branch or tag has “secret”, but a stash still has it (“After it”).' });
      expect(await test.plan(remove('untracked.env'))).toMatchObject({ ok: false, problem: expect.stringContaining('(“Before it”)') });
    } finally {
      await test.git('worktree', 'remove', '--force', folder);
    }
  });

  it('says what the file was called before', async () => {
    const test = await TestRepo.create();
    await test.commitFile('old.env', 'a long enough password\n');
    await test.git('mv', 'old.env', 'new.env');
    await test.git('commit', '--quiet', '-m', 'Rename');
    for (const [path, other] of [['new.env', 'old.env'], ['old.env', 'new.env']] as const) {
      expect(await test.plan(remove(path))).toMatchObject({ plan: { warnings: expect.arrayContaining([expect.stringContaining(`also called “${other}”`)]) } });
    }
  });

  it('warns when a remote has it, and leaves remote branches as they are', async () => {
    const { local } = await TestRepo.withRemote();
    await local.commitFile('secret', '1\n', 'Leak');
    const quiet = await local.plan(remove('secret'));
    expect(quiet).toMatchObject({ ok: true });
    expect(JSON.stringify(quiet)).not.toContain('force push');
    await local.git('push', '--quiet');
    const pushed = await local.git('rev-parse', 'origin/main');
    expect(JSON.stringify(await local.plan(remove('secret')))).toContain('change that password first');
    expect(await local.performOk(remove('secret'))).toMatchObject({ message: expect.stringContaining('until you force push') });
    expect(await local.git('rev-parse', 'origin/main')).toBe(pushed);
    await local.performOk({ type: 'push', force: true });
    expect(await local.git('rev-parse', 'origin/main')).toBe(await local.git('rev-parse', 'main'));
  });

  it('refuses when nothing would come of it', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('switch', '--quiet', '-c', 'side');
    await local.commitFile('there', '1\n');
    await local.git('push', '--quiet', 'origin', 'side');
    await local.git('switch', '--quiet', 'main');
    await local.git('branch', '--quiet', '-D', 'side');
    expect(await local.plan(remove('there'))).toMatchObject({ ok: false, problem: expect.stringContaining('Only branches on the remote') });
    expect(await local.plan(remove('readme.md'))).toMatchObject({ ok: false, problem: 'No commit has “readme.md”.' });
    expect(await local.plan(remove('*'))).toMatchObject({ ok: false, problem: 'No commit has “*”.' });
    const empty = await TestRepo.create({ commit: false });
    expect(await empty.plan(remove('a'))).toMatchObject({ ok: false, problem: 'There are no commits yet.' });
  });

  it('refuses while a branch with it is open in another folder', async () => {
    const test = await leaked();
    await test.performOk({ type: 'addWorktree', branch: 'side', create: false, folder: 'beside' });
    expect(await test.plan(remove(SECRET))).toMatchObject({ ok: false, problem: expect.stringContaining('open in the folder “beside”') });
    // A branch that never had it doesn’t matter.
    expect(await test.plan(remove('side.txt'))).toMatchObject({ ok: false });
    await test.git('switch', '--quiet', '-c', 'last');
    await test.commitFile('last.txt', '1\n');
    expect(await test.plan(remove('last.txt'))).toMatchObject({ ok: true });
  });

  it('refuses in a copy without older commits, unless it only came later', async () => {
    const source = await leaked();
    const parent = `${source.root}-shallow`;
    await source.runner.run(source.root, ['clone', '--quiet', '--depth=2', `file://${source.root.replaceAll('\\', '/')}`, parent]);
    const test = await TestRepo.at(parent);
    expect(await test.plan(remove(SECRET))).toMatchObject({ ok: false, problem: expect.stringContaining('Older commits aren’t on this computer') });
    await test.commitFile('later', '1\n');
    await test.commitFile('last', '1\n', 'Last');
    await test.performOk(remove('later'));
    expect(await test.git('log', '-1', '--format=%s')).toBe('Last');
    expect(await test.repo.shallow()).toBe(true);
  });

  it('changes nothing when it’s cancelled or fails halfway', async () => {
    const test = await leaked();
    await test.write('.gitignore', '');
    const before = await test.fingerprint();
    const planned = await test.plan(remove(SECRET, true));
    if (!planned.ok) throw new Error(planned.problem);
    const stop = new AbortController();
    stop.abort();
    expect(await test.service.execute(remove(SECRET, true), planned.plan.fingerprint, stop.signal)).toMatchObject({ status: 'failed', message: 'Cancelled.' });
    expect(await test.fingerprint()).toBe(before);
    // Someone else’s Git is busy with a branch, after the file already left the index.
    await test.write('.git/refs/heads/side.lock', '');
    expect(await test.perform(remove(SECRET, true))).toMatchObject({ status: 'failed' });
    await test.remove('.git/refs/heads/side.lock');
    expect(await test.fingerprint()).toBe(before);
    expect(await test.git('for-each-ref', 'refs/worktree/gitplex-rebuild')).toBe('');
  });
});
