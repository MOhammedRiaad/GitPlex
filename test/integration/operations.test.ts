import { chmod } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

describe('staging', () => {
  it('stages and unstages edits, deletions, renames and awkward names', async () => {
    const test = await TestRepo.create();
    await test.commitFile('gone.txt', 'x');
    await test.remove('gone.txt');
    await test.write('[new] name.txt', 'x');
    await test.write('-dash.txt', 'something else');
    const { unstaged } = await test.repo.status();
    await test.performOk({ type: 'stage', paths: unstaged.map((file) => file.path) });
    const staged = await test.repo.status();
    expect(staged.unstaged).toEqual([]);
    expect(staged.staged).toEqual([
      { path: '-dash.txt', kind: 'added' },
      { path: '[new] name.txt', origPath: 'gone.txt', kind: 'renamed' },
    ]);
    await test.performOk({ type: 'unstage', paths: staged.staged.map((file) => file.path) });
    expect((await test.repo.status()).staged).toEqual([]);
  });

  it('treats special characters in names as plain text', async () => {
    const test = await TestRepo.create();
    await test.write('[ab].txt', '1');
    await test.write('a.txt', '1');
    await test.performOk({ type: 'stage', paths: ['[ab].txt'] });
    expect((await test.repo.status()).staged.map((file) => file.path)).toEqual(['[ab].txt']);
  });

  it('unstages before the first commit', async () => {
    const test = await TestRepo.create({ commit: false });
    await test.write('a.txt', 'a');
    await test.performOk({ type: 'stage', paths: ['a.txt'] });
    await test.performOk({ type: 'unstage', paths: ['a.txt'] });
    expect((await test.repo.status()).unstaged).toEqual([{ path: 'a.txt', kind: 'untracked' }]);
  });
});

describe('running actions', () => {
  it('never overwrites local changes, and undo leaves everything as it was', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('README.md', 'side\n');
    await test.git('switch', '--quiet', 'main');
    await test.write('README.md', 'unsaved work\n');
    const before = await test.fingerprint();
    expect(await test.perform({ type: 'switchBranch', branch: 'side' })).toMatchObject({
      status: 'conflicts',
      message: expect.stringContaining('Your own changes overlap'),
    });
    expect(await test.git('show', 'stash@{0}:README.md')).toBe('unsaved work');
    expect(await test.read('README.md')).toContain('unsaved work');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('runs nothing when the repository changed after the preview', async () => {
    const test = await TestRepo.create();
    const request = { type: 'createBranch', name: 'x', checkout: true } as const;
    const planned = await test.plan(request);
    await test.commitFile('a.txt', 'a');
    const result = await test.service.execute(request, planned.ok ? planned.plan.fingerprint : '');
    expect(result.status).toBe('changed');
    expect((await test.repo.refs()).map((ref) => ref.name)).toEqual(['main']);
  });

  it('reports a request that stopped being possible', async () => {
    const test = await TestRepo.create();
    const request = { type: 'createBranch', name: 'x', checkout: false } as const;
    const planned = await test.plan(request);
    await test.git('branch', 'x');
    expect(await test.service.execute(request, planned.ok ? planned.plan.fingerprint : '')).toMatchObject({
      status: 'failed',
      message: 'A branch named “x” already exists.',
    });
  });

  it('runs actions one after another', async () => {
    const test = await TestRepo.create();
    const create = (name: string) => test.perform({ type: 'createBranch', name, checkout: false });
    const results = await Promise.all(['a', 'b', 'c'].map(create));
    expect(results.map((result) => result.status)).toEqual(['done', 'done', 'done']);
  });

  it('doesn’t change how hooks see file patterns', async () => {
    const test = await TestRepo.create();
    await test.write('.git/hooks/pre-commit', '#!/bin/sh\necho "[$GIT_LITERAL_PATHSPECS]" > .git/seen\n');
    await chmod(`${test.root}/.git/hooks/pre-commit`, 0o755);
    await test.write('a.txt', 'a');
    await test.performOk({ type: 'commit', message: 'x', amend: false, all: true });
    expect(await test.read('.git/seen')).toBe('[]\n');
  });

  it('explains when a hook stops a commit', async () => {
    const test = await TestRepo.create();
    await test.write('.git/hooks/pre-commit', '#!/bin/sh\necho "pre-commit: lint failed" >&2\nexit 1\n');
    await chmod(`${test.root}/.git/hooks/pre-commit`, 0o755);
    await test.write('a.txt', 'a');
    const result = await test.perform({ type: 'commit', message: 'x', amend: false, all: true });
    expect(result).toMatchObject({ status: 'failed', output: 'pre-commit: lint failed' });
    // Staging happened before the hook ran. It’s taken back, so that nothing is left to undo.
    expect(await test.service.state()).toMatchObject({ staged: [], unstaged: [{ path: 'a.txt' }], undo: null });
  });
});
