import { chmod, readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const split = (commit: string, paths: string[], first = 'First half', second = 'Second half') =>
  ({ type: 'splitCommit', commit, paths, first, second }) as const;
/** Oldest first, each with the files it changes. */
const history = async (test: TestRepo) =>
  (await test.git('log', '--reverse', '--format=%x01%s', '--name-status', '--no-renames'))
    .split('\x01')
    .slice(1)
    .map((entry) => entry.split('\n').filter(Boolean).join(' ').replaceAll('\t', ' '));
const tree = (test: TestRepo) => test.git('rev-parse', 'HEAD^{tree}');
const leftovers = async (test: TestRepo) =>
  (await readdir(test.repo.gitDir)).filter((name) => /^(gitplex|rebase)/.test(name));

/** “Initial commit”, then a commit by someone else with several files, then two more. */
async function example() {
  const test = await TestRepo.create();
  await test.write('a.txt', 'a\n');
  await test.write('dir/b.txt', 'b\n');
  await test.write('[c].txt', 'c\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Too much\n\n#12 is in here', '--author=Ada <ada@example.com>', '--date=2020-01-02T03:04:05Z');
  const big = await test.git('rev-parse', 'HEAD');
  await test.commitFile('a.txt', 'a\nmore\n', 'Change a');
  await test.git('commit', '--quiet', '--allow-empty', '-m', 'Nothing');
  return { test, big };
}

describe('splitting a commit', () => {
  it('makes two and builds the newer ones on top, without changing any file', async () => {
    const { test, big } = await example();
    await test.write('untracked.txt', 'fine\n');
    const [before, files] = [await test.fingerprint(), await tree(test)];
    await test.performOk(split(big, ['[c].txt'], '#1 Add c', 'Add a and b'));
    expect(await history(test)).toEqual([
      'Initial commit A README.md',
      '#1 Add c A [c].txt',
      'Add a and b A a.txt A dir/b.txt',
      'Change a M a.txt',
      'Nothing',
    ]);
    expect(await tree(test)).toBe(files);
    expect(await test.git('status', '--porcelain')).toBe('?? untracked.txt');
    const authors = await test.git('log', '--format=%an %ad', '--date=format:%Y', 'HEAD~4..HEAD~2');
    expect(authors).toBe('Ada 2020\nAda 2020');
    expect(await leftovers(test)).toEqual([]);

    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await tree(test)).toBe(files);
  });

  it('keeps the original message for the second one when it isn’t changed', async () => {
    const { test, big } = await example();
    const request = split(big, ['a.txt'], 'Add a', 'Too much\n\n#12 is in here');
    const planned = await test.plan(request);
    expect(planned.ok && planned.plan.steps.filter((step) => step.args.includes('--message'))).toHaveLength(1);
    await test.performOk(request);
    expect(await test.git('log', '-1', '--format=%B', 'HEAD~2')).toBe('Too much\n\n#12 is in here');
  });

  it('works for the first commit of a repository, and for the latest', async () => {
    const test = await TestRepo.create({ commit: false });
    await test.write('a.txt', 'a\n');
    await test.write('b.txt', 'b\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Start');
    const first = await test.git('rev-parse', 'HEAD');
    await test.performOk(split(first, ['b.txt'], 'B', 'A'));
    expect(await history(test)).toEqual(['B A b.txt', 'A A a.txt']);
    await test.performOk({ type: 'undo' });
    expect(await test.git('rev-parse', 'HEAD')).toBe(first);
  });

  it('keeps a rename in one piece, and splits deletions', async () => {
    const test = await TestRepo.create();
    await test.commitFile('old.txt', 'one\ntwo\nthree\n');
    await test.commitFile('gone.txt', 'x\n');
    await test.git('mv', 'old.txt', 'new.txt');
    await test.git('rm', '--quiet', 'gone.txt');
    await test.write('README.md', 'changed\n');
    await test.git('commit', '--quiet', '--all', '-m', 'Mix');
    const mix = await test.git('rev-parse', 'HEAD');
    const files = await tree(test);
    await test.performOk(split(mix, ['new.txt'], 'Rename', 'Rest'));
    expect((await history(test)).slice(-2)).toEqual(['Rename A new.txt D old.txt', 'Rest M README.md D gone.txt']);
    expect(await tree(test)).toBe(files);
  });

  it('isn’t stopped by checks, or by the user’s own editor', async () => {
    const { test, big } = await example();
    await test.write('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    await test.git('update-index', '--refresh');
    await test.git('config', 'core.editor', 'false');
    await test.git('config', 'sequence.editor', 'false');
    await test.performOk(split(big, ['a.txt']));
    expect(await history(test)).toHaveLength(5);
  });

  it.each([
    ['first', ['a.txt'], 'gpg.program'],
    ['second', ['a.txt', 'dir/b.txt'], 'hook'],
  ])('goes back to the start when saving the %s commit fails', async (_, paths, cause) => {
    const { test, big } = await example();
    const before = await test.fingerprint();
    if (cause === 'hook') {
      // This one also runs without checks. It only stops commits that add “[c].txt”.
      await test.write('.git/hooks/prepare-commit-msg', '#!/bin/sh\n! git ls-files --error-unmatch ":(literal)[c].txt" 2>/dev/null\n');
      await chmod(`${test.root}/.git/hooks/prepare-commit-msg`, 0o755);
      expect(await test.perform(split(big, paths))).toMatchObject({ status: 'failed' });
      expect(await test.service.state()).toMatchObject({ inProgress: null });
      expect(await test.fingerprint()).toBe(before);
      return;
    }
    // Signing fails, but only once the first commit gets saved.
    await test.git('config', 'commit.gpgSign', 'true');
    await test.git('config', 'gpg.program', 'no-such-program');
    expect(await test.perform(split(big, paths))).toMatchObject({ status: 'failed' });
    expect(await test.service.state()).toMatchObject({ inProgress: null });
    expect(await test.fingerprint()).toBe(before);
    expect(await leftovers(test)).toEqual([]);
  });

  it('refuses what it can’t do', async () => {
    const { test, big } = await example();
    const refusal = async (...args: Parameters<typeof split>) => {
      const planned = await test.plan(split(...args));
      return planned.ok ? null : planned.problem;
    };
    const head = await test.git('rev-parse', 'HEAD~1');
    expect(await refusal(big, [])).toBe('Choose the files for the first commit.');
    expect(await refusal(big, ['a.txt', 'dir/b.txt', '[c].txt'])).toContain('Leave at least one file');
    expect(await refusal(big, ['nope.txt'])).toContain('aren’t in this commit');
    expect(await refusal(big, ['a.txt'], ' ')).toBe('Write a message for the first commit.');
    expect(await refusal(big, ['a.txt'], 'x', '')).toBe('Write a message for the second commit.');
    expect(await refusal(head, ['a.txt'])).toBe('Leave at least one line for the second commit.');
    expect(await refusal(await test.git('rev-parse', 'HEAD'), ['a.txt'])).toBe('This commit doesn’t change any files.');
    await test.write('a.txt', 'edited\n');
    expect(await refusal(big, ['a.txt'])).toContain('aren’t committed');
    await test.git('checkout', '--', 'a.txt');

    await test.git('switch', '--quiet', '-c', 'side', big);
    await test.write('x.txt', 'x\n');
    await test.write('y.txt', 'y\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Side');
    const side = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', 'main');
    expect(await refusal(side, ['x.txt'])).toContain('isn’t part of your branch');
    await test.git('merge', '--quiet', '--no-edit', 'side');
    expect(await refusal(big, ['a.txt'])).toContain('There’s a merge after this commit');
    expect(await refusal(await test.git('rev-parse', 'HEAD'), ['x.txt'])).toBe('A merge can’t be split.');
  });

  it('refuses to separate a file from the folder that replaced it', async () => {
    const test = await TestRepo.create();
    await test.commitFile('thing', 'x\n');
    await test.remove('thing');
    await test.write('thing/inside.txt', 'y\n');
    await test.write('other.txt', 'z\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Replace');
    const commit = await test.git('rev-parse', 'HEAD');
    expect(await test.plan(split(commit, ['thing']))).toMatchObject({ ok: false, suggestion: 'Keep them in the same commit.' });
    await test.performOk(split(commit, ['other.txt']));
    expect((await history(test)).slice(-2)).toEqual(['First half A other.txt', 'Second half D thing A thing/inside.txt']);
  });

  it('warns about a remote and other branches, and only then', async () => {
    const { local } = await TestRepo.withRemote();
    await local.write('a.txt', 'a\n');
    await local.write('b.txt', 'b\n');
    await local.git('add', '--all');
    await local.git('commit', '--quiet', '-m', 'Both');
    const both = await local.git('rev-parse', 'HEAD');
    const warnings = async () => {
      const planned = await local.plan(split(both, ['a.txt']));
      return planned.ok && planned.plan.warnings;
    };
    expect(await warnings()).toEqual([]);
    await local.git('branch', 'keeper');
    await local.git('push', '--quiet');
    expect(await warnings()).toEqual([expect.stringContaining('already on a remote'), '“keeper” keeps the old commits.']);
  });

  it('works when only some folders are on disk', async () => {
    const { test, big } = await example();
    await test.git('sparse-checkout', 'init', '--cone');
    await test.git('sparse-checkout', 'set', 'nothing');
    const files = await tree(test);
    await test.performOk(split(big, ['a.txt']));
    expect(await tree(test)).toBe(files);
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(await test.read('dir/b.txt')).toBeNull();
  });
});
