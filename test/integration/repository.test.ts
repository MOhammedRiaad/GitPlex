import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { GitError } from '../../src/core/git/errors';
import { Repository } from '../../src/core/git/repository';
import { type CommandLogEntry, GitRunner } from '../../src/core/git/runner';
import { branchNameProblem } from '../../src/shared/branchName';
import { gitSupports } from '../helpers/gitVersion';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';
import { wait } from '../helpers/wait';

describe('opening a repository', () => {
  it('finds the top folder from a subfolder', async () => {
    const test = await TestRepo.create();
    await mkdir(join(test.root, 'a/b'), { recursive: true });
    const repo = await Repository.open(test.runner, join(test.root, 'a/b'));
    expect(join(repo.root)).toBe(join(test.root));
    expect(repo.name).toBe('project');
  });

  it('says when a folder isn’t a repository', async () => {
    await expect(Repository.open(new GitRunner(), await temporaryFolder())).rejects.toMatchObject({
      kind: 'not-a-repository',
    });
  });

  it('refuses a bare repository', async () => {
    const test = await TestRepo.create({ bare: true });
    await expect(Repository.open(test.runner, test.root)).rejects.toMatchObject({ kind: 'not-a-repository' });
  });

  it('separates the worktree’s own Git folder from the shared one', async () => {
    const test = await TestRepo.create();
    const path = join(await temporaryFolder(), 'second');
    await test.git('worktree', 'add', '--quiet', '-b', 'second', path);
    const repo = await Repository.open(test.runner, path);
    expect(repo.gitDir).toContain('worktrees');
    expect(join(repo.commonDir)).toBe(join(test.repo.commonDir));
  });
});

describe('reading a repository', () => {
  it('works before the first commit', async () => {
    const test = await TestRepo.create({ commit: false });
    expect(await test.service.state()).toMatchObject({ head: { branch: 'main', oid: null }, refs: [], undo: null });
    expect(await test.repo.log(10)).toEqual({ commits: [], hasMore: false });
  });

  it('reports awkward file names exactly', async () => {
    const test = await TestRepo.create();
    const names = ['with space.txt', 'ünï/çödé.txt', '[a].txt', "quote's.txt", '-dash.txt', '#hash.txt'];
    for (const name of names) await test.write(name, 'x');
    const { unstaged } = await test.repo.status();
    expect(unstaged.map((file) => file.path).sort()).toEqual([...names].sort());
    await test.git('add', '--all');
    for (const name of names) {
      expect((await test.repo.blob('', name)).toString()).toBe('x');
      expect(await test.repo.blobExists('', name)).toBe(true);
      expect(await test.repo.blobExists('HEAD', name)).toBe(false);
    }
  });

  it('pages through history of every branch, newest first', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    const side = await test.commitFile('side.txt', '1', 'Side');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('a.txt', '1', 'Second');
    const all = await test.repo.log(10);
    expect(all.commits).toHaveLength(3);
    expect(all.commits.map((commit) => commit.oid)).toContain(side);
    expect(all.commits.at(-1)?.subject).toBe('Initial commit');
    expect(all.hasMore).toBe(false);
    expect(await test.repo.log(2)).toMatchObject({ hasMore: true, commits: [{}, {}] });
  });

  it('shows a detached HEAD that no branch holds', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '--detach');
    const oid = await test.commitFile('a.txt', '1', 'Loose');
    expect((await test.repo.log(10)).commits[0]?.oid).toBe(oid);
  });

  it('hides restore points from history and refs', async () => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'createBranch', name: 'x', checkout: false });
    expect((await test.repo.log(10)).commits).toHaveLength(1);
    expect((await test.repo.refs()).map((ref) => ref.name)).toEqual(['main', 'x']);
  });

  it('describes a commit with its message and files', async () => {
    const test = await TestRepo.create();
    await test.write('new.txt', 'n');
    await test.git('mv', 'README.md', 'DOCS.md');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Subject', '-m', 'Body line 1\nBody line 2');
    const details = await test.repo.commit(await test.git('rev-parse', 'HEAD'));
    expect(details).toMatchObject({ subject: 'Subject', body: 'Body line 1\nBody line 2', published: false });
    expect(details.files).toEqual([
      { path: 'DOCS.md', origPath: 'README.md', kind: 'renamed' },
      { path: 'new.txt', kind: 'added' },
    ]);
  });

  it('describes the first commit, and what a merge brought in', async () => {
    const test = await TestRepo.create();
    const first = await test.git('rev-parse', 'HEAD');
    expect((await test.repo.commit(first)).files).toEqual([{ path: 'README.md', kind: 'added' }]);
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', '1');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '--no-edit', 'side');
    const merge = await test.repo.commit(await test.git('rev-parse', 'HEAD'));
    expect(merge.parents).toHaveLength(2);
    expect(merge.files).toEqual([{ path: 'side.txt', kind: 'added' }]);
  });

  it('never treats a revision as an option', async () => {
    const test = await TestRepo.create();
    expect(await test.repo.resolve('--all')).toBeNull();
    expect(await test.repo.resolve('no-such-branch')).toBeNull();
  });

  it('reads file contents at a revision and in the index', async () => {
    const test = await TestRepo.create();
    const binary = Buffer.from([0, 255, 1, 254]);
    await test.write('data.bin', binary);
    await test.git('add', '--all');
    expect(await test.repo.blob('', 'data.bin')).toEqual(binary);
    expect((await test.repo.blob('HEAD', 'README.md')).toString()).toBe('hello\n');
    await expect(test.repo.blob('HEAD', 'missing')).rejects.toThrow();
  });

  it('predicts conflicts without touching anything', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const before = await test.fingerprint();
    if (test.repo.supports(2, 38)) {
      expect(await test.repo.predictConflicts('main', 'other')).toEqual(['shared.txt']);
      expect(await test.repo.predictConflicts('main', 'main')).toEqual([]);
    }
    expect(await test.fingerprint()).toBe(before);
  });
});

describe('GitRunner', () => {
  it('reports a missing Git', async () => {
    const runner = new GitRunner({ gitPath: 'no-such-git-anywhere' });
    await expect(runner.run(await temporaryFolder(), ['status'])).rejects.toMatchObject({ kind: 'git-missing' });
  });

  it('logs every command with its result', async () => {
    const entries: CommandLogEntry[] = [];
    const runner = new GitRunner({ onCommand: (entry) => entries.push(entry) });
    const folder = await temporaryFolder();
    await runner.run(folder, ['--version']);
    await runner.run(folder, ['status']).catch(() => undefined);
    expect(entries.map((entry) => entry.code)).toEqual([0, 128]);
    expect(entries[1]?.stderr).toContain('not a git repository');
  });

  it('stops when cancelled or out of time', async () => {
    const test = await TestRepo.create();
    const waiting = ['-c', `alias.wait=!${wait(5000)}`, 'wait'];
    const signal = AbortSignal.abort();
    await expect(test.runner.run(test.root, waiting, { signal })).rejects.toMatchObject({ kind: 'cancelled' });
    await expect(test.runner.run(test.root, waiting, { timeoutMs: 100 })).rejects.toMatchObject({ kind: 'timeout' });
  });

  // Elsewhere, Git passes the signal on by itself.
  it.runIf(process.platform === 'win32')('also stops the programs that Git started', async () => {
    const test = await TestRepo.create();
    const stop = new AbortController();
    const running = test.runner.run(test.root, ['-c', `alias.wait=!echo > started; ${wait(3000)}; echo > finished`, 'wait'], { signal: stop.signal });
    await expect.poll(() => test.read('started'), { timeout: 10_000 }).not.toBeNull();
    stop.abort();
    await expect(running).rejects.toMatchObject({ kind: 'cancelled' });
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(await test.read('finished')).toBeNull();
  });

  it('stops when there’s more output than asked for', async () => {
    const test = await TestRepo.create();
    await test.write('large.txt', 'x'.repeat(200_000));
    const oid = await test.git('hash-object', '-w', 'large.txt');
    await expect(test.runner.run(test.root, ['cat-file', 'blob', oid], { maxBuffer: 100_000 })).rejects.toMatchObject({ kind: 'too-large' });
    expect((await test.runner.run(test.root, ['cat-file', 'blob', oid], { maxBuffer: 200_000 })).stdout).toHaveLength(200_000);
  });

  it('never logs a password that Git repeats', async () => {
    const entries: CommandLogEntry[] = [];
    const runner = new GitRunner({ onCommand: (entry) => entries.push(entry) });
    const failure = runner.run(await temporaryFolder(), ['clone', 'nowhere://ada:secret@example.com/a.git']);
    await expect(failure).rejects.toSatisfy((error: GitError) => !`${error.message} ${error.stderr}`.includes('secret'));
    expect(entries[0]!.stderr).not.toContain('secret');
  });

  it('follows settings from the environment, as Git in a terminal does', async () => {
    const test = await TestRepo.create();
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'gitplex.test', GIT_CONFIG_VALUE_0: 'yes' });
    try {
      const { stdout } = await new GitRunner().run(test.root, ['config', 'gitplex.test'], { okCodes: [0, 1] });
      expect(stdout.trim()).toBe(gitSupports(2, 31) ? 'yes' : '');
    } finally {
      for (const name of ['COUNT', 'KEY_0', 'VALUE_0']) delete process.env[`GIT_CONFIG_${name}`];
    }
  });

  it('ignores variables that point at another repository', async () => {
    const test = await TestRepo.create();
    process.env['GIT_DIR'] = '/nowhere';
    try {
      expect((await new GitRunner().run(test.root, ['rev-parse', 'HEAD'])).code).toBe(0);
    } finally {
      delete process.env['GIT_DIR'];
    }
  });
});

describe('branch name rules', () => {
  it('agree with Git', async () => {
    const test = await TestRepo.create();
    const piece = fc.constantFrom('a', 'B', '-', '.', '/', '@', '{', '~', ':', ' ', '\\', 'é', '.lock', '..', 'HEAD', '*');
    const names = await fc.sample(fc.array(piece, { minLength: 1, maxLength: 5 }).map((parts) => parts.join('')), { numRuns: 80 });
    const batches = Array.from({ length: 8 }, (_, i) => names.filter((_n, index) => index % 8 === i));
    await Promise.all(
      batches.map(async (batch) => {
        for (const name of batch) {
          const { code } = await test.runner.run(test.root, ['check-ref-format', `refs/heads/${name}`], {
            okCodes: [0, 1],
          });
          // Git stores these, but then reads them as an option or as the current commit.
          const misleading = name.startsWith('-') || name === '@' || name === 'HEAD';
          expect({ name, ok: branchNameProblem(name) === null }).toEqual({ name, ok: code === 0 && !misleading });
        }
      }),
    );
  });
});
