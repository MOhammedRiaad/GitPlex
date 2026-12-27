import { describe, expect, it } from 'vitest';
import { committedFile, websiteInfo, websiteLink } from '../../src/core/git/website';
import type { WebTarget } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const GITHUB = 'https://github.com/team/app';

/** A clone with a pushed main branch, and an address of a server. The tracking branches stay. */
async function project(url = `${GITHUB}.git`) {
  const { local } = await TestRepo.withRemote();
  await local.git('remote', 'set-url', 'origin', url);
  return local;
}

const head = (test: TestRepo) => test.git('rev-parse', 'HEAD');
const link = (test: TestRepo, target: WebTarget, known = {}) => websiteLink(test.repo, target, known);

/** A branch with a commit that is pushed, or looks so. */
async function branch(test: TestRepo, name: string, push = true) {
  await test.git('switch', '--quiet', '-c', name);
  const oid = await test.commitFile('work.txt', 'x\n', 'Work');
  if (push) await test.git('update-ref', `refs/remotes/origin/${name}`, oid);
  return oid;
}

describe('a link to the website', () => {
  it('leads to the project, a commit and a branch', async () => {
    const test = await project();
    expect(await link(test, { kind: 'project' })).toBe(GITHUB);
    const oid = await head(test);
    expect(await link(test, { kind: 'commit', commit: oid })).toBe(`${GITHUB}/commit/${oid}`);
    expect(await link(test, { kind: 'branch', ref: 'refs/heads/main' })).toBe(`${GITHUB}/tree/main`);
    expect(await link(test, { kind: 'branch', ref: 'refs/remotes/origin/main' })).toBe(`${GITHUB}/tree/main`);
  });

  it('follows the settings that rewrite addresses', async () => {
    const test = await project('gh:team/app');
    await test.git('config', 'url.https://github.com/.insteadOf', 'gh:');
    expect(await link(test, { kind: 'project' })).toBe(GITHUB);
  });

  it('says to push a commit that isn’t on a remote', async () => {
    const test = await project();
    const oid = await test.commitFile('new.txt', 'x\n', 'Local');
    await expect(link(test, { kind: 'commit', commit: oid })).rejects.toThrow('This commit isn’t on a remote yet, as far as the last fetch knows.');
  });

  it('says to push a branch that isn’t on a remote', async () => {
    const test = await project();
    await branch(test, 'topic', false);
    await expect(link(test, { kind: 'branch', ref: 'refs/heads/topic' })).rejects.toThrow('“topic” isn’t on a remote yet');
    await expect(link(test, { kind: 'branch', ref: 'refs/remotes/origin/topic' })).rejects.toThrow('doesn’t exist anymore');
    // A new branch often follows the main one, which isn’t where it is.
    await test.git('branch', '--quiet', '--set-upstream-to=origin/main', 'topic');
    await expect(link(test, { kind: 'branch', ref: 'refs/heads/topic' })).rejects.toThrow('“topic” isn’t on a remote yet');
  });

  it('finds a branch that was pushed under another name', async () => {
    const test = await project();
    await branch(test, 'topic', false);
    await test.git('update-ref', 'refs/remotes/origin/elsewhere', 'HEAD');
    await test.git('branch', '--quiet', '--set-upstream-to=origin/elsewhere', 'topic');
    expect(await link(test, { kind: 'branch', ref: 'refs/heads/topic' })).toBe(`${GITHUB}/tree/elsewhere`);
  });

  it('reads names with spaces, quotes, non-ASCII and leading dashes', async () => {
    const test = await project();
    for (const name of ["it's", 'ümlaut', '-dash', 'a/b']) {
      await test.git('update-ref', `refs/remotes/origin/${name}`, 'HEAD');
      const url = await link(test, { kind: 'branch', ref: `refs/remotes/origin/${name}` });
      expect(url, name).toBe(`${GITHUB}/tree/${name.split('/').map(encodeURIComponent).join('/')}`);
    }
  });

  it('takes a remote that has the commit, and the default one first', async () => {
    const test = await project();
    await test.git('remote', 'add', 'other', 'https://gitlab.com/o/p.git');
    const oid = await test.commitFile('new.txt', 'x\n', 'Local');
    await test.git('update-ref', 'refs/remotes/other/side', oid);
    expect(await link(test, { kind: 'commit', commit: oid })).toBe(`https://gitlab.com/o/p/-/commit/${oid}`);
    await test.git('update-ref', 'refs/remotes/origin/side', oid);
    expect(await link(test, { kind: 'commit', commit: oid })).toBe(`${GITHUB}/commit/${oid}`);
  });

  it('copes with a commit that’s gone, no remote and a folder as remote', async () => {
    const test = await TestRepo.create();
    await expect(link(test, { kind: 'commit', commit: 'b'.repeat(40) })).rejects.toThrow('doesn’t exist anymore');
    await expect(link(test, { kind: 'project' })).rejects.toThrow('isn’t connected to a remote');
    await expect(link(test, { kind: 'commit', commit: await head(test) })).rejects.toThrow('isn’t connected to a remote');
    await expect(link(test, { kind: 'branch', ref: 'refs/heads/main' })).rejects.toThrow('isn’t connected to a remote');
    const { local } = await TestRepo.withRemote();
    await expect(link(local, { kind: 'project' })).rejects.toThrow('“origin” is a folder, so it has no website.');
  });

  it('works without a branch', async () => {
    const test = await project();
    await test.git('switch', '--quiet', '--detach');
    expect(await link(test, { kind: 'project' })).toBe(GITHUB);
    expect(await link(test, { kind: 'commit', commit: await head(test) })).toContain('/commit/');
  });

  it('uses the setting for a host it doesn’t know, and marks that in the error', async () => {
    const test = await project('git@git.example.com:team/app.git');
    await expect(link(test, { kind: 'project' })).rejects.toMatchObject({ settings: true, message: expect.stringContaining('git.example.com') });
    expect(await link(test, { kind: 'project' }, { 'git.example.com': 'gitea' })).toBe('https://git.example.com/team/app');
  });
});

describe('a link to a pull request', () => {
  it('asks to merge a published branch into the main one', async () => {
    const test = await project();
    await branch(test, 'topic');
    expect(await link(test, { kind: 'pullRequest', ref: 'refs/heads/topic' })).toBe(`${GITHUB}/compare/main...topic?expand=1`);
    expect(await websiteInfo(test.repo, {})).toEqual({ available: true, name: 'GitHub', request: 'pull request' });
  });

  it('isn’t offered for the main branch, or one that isn’t pushed', async () => {
    const test = await project();
    await expect(link(test, { kind: 'pullRequest', ref: 'refs/heads/main' })).rejects.toThrow('main branch');
    expect(await websiteInfo(test.repo, {})).toMatchObject({ request: null });
    await branch(test, 'topic', false);
    await expect(link(test, { kind: 'pullRequest', ref: 'refs/heads/topic' })).rejects.toThrow('isn’t on a remote yet');
    expect(await websiteInfo(test.repo, {})).toMatchObject({ request: null });
  });

  it('takes the main branch from the remote, whatever its name', async () => {
    const test = await project();
    await branch(test, 'release');
    await test.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release');
    await expect(link(test, { kind: 'pullRequest', ref: 'refs/heads/release' })).rejects.toThrow('main branch');
  });

  it('is called a merge request on GitLab', async () => {
    const test = await project('git@gitlab.com:team/app.git');
    await branch(test, 'topic');
    expect(await websiteInfo(test.repo, {})).toEqual({ available: true, name: 'GitLab', request: 'merge request' });
  });

  it('goes to the original on GitHub from a fork, naming the owner', async () => {
    const test = await project('https://github.com/ada/app.git');
    await test.git('remote', 'add', 'upstream', 'https://github.com/team/app.git');
    await test.git('update-ref', 'refs/remotes/upstream/main', 'HEAD');
    await branch(test, 'topic');
    expect(await link(test, { kind: 'pullRequest', ref: 'refs/heads/topic' })).toBe(`${GITHUB}/compare/main...ada:topic?expand=1`);
  });

  it('stays in your own project on other servers', async () => {
    const test = await project('https://gitlab.com/ada/app.git');
    await test.git('remote', 'add', 'upstream', 'https://gitlab.com/team/app.git');
    await test.git('update-ref', 'refs/remotes/upstream/main', 'HEAD');
    await branch(test, 'topic');
    expect(await link(test, { kind: 'pullRequest', ref: 'refs/heads/topic' })).toContain('https://gitlab.com/ada/app/-/merge_requests/new');
  });

  it('says what’s known about the remotes', async () => {
    const bare = await TestRepo.create();
    expect(await websiteInfo(bare.repo, {})).toEqual({ available: false, name: null, request: null });
    const { local } = await TestRepo.withRemote();
    expect(await websiteInfo(local.repo, {})).toEqual({ available: false, name: null, request: null });
    const unknown = await project('git@git.example.com:team/app.git');
    expect(await websiteInfo(unknown.repo, {})).toEqual({ available: true, name: null, request: null });
    const empty = await TestRepo.create({ commit: false });
    expect(await websiteInfo(empty.repo, {})).toEqual({ available: false, name: null, request: null });
  });
});

describe('a file at the commit that’s checked out', () => {
  const lines = 'one\ntwo\nthree\nfour\nfive\n';
  async function file(path = 'code.txt') {
    const test = await TestRepo.create();
    await test.commitFile(path, lines, 'Add code');
    return test;
  }

  it('keeps the lines of a clean file', async () => {
    const test = await file();
    expect(await committedFile(test.repo, 'code.txt', { from: 2, to: 4 })).toEqual({ kind: 'file', commit: await head(test), path: 'code.txt', from: 2, to: 4 });
    expect(await committedFile(test.repo, 'code.txt')).toEqual({ kind: 'file', commit: await head(test), path: 'code.txt' });
  });

  it('maps lines back past changes above them', async () => {
    const test = await file();
    await test.write('code.txt', `new\nnew\n${lines}`);
    expect(await committedFile(test.repo, 'code.txt', { from: 4, to: 5 })).toMatchObject({ from: 2, to: 3 });
    await test.git('add', 'code.txt');
    expect(await committedFile(test.repo, 'code.txt', { from: 4, to: 5 })).toMatchObject({ from: 2, to: 3 });
  });

  it('says when lines aren’t committed yet', async () => {
    const test = await file();
    await test.write('code.txt', 'one\nchanged\nthree\nfour\nfive\n');
    await expect(committedFile(test.repo, 'code.txt', { from: 2, to: 2 })).rejects.toThrow('These lines aren’t committed yet.');
    await expect(committedFile(test.repo, 'code.txt', { from: 1, to: 3 })).rejects.toThrow('Some of these lines aren’t committed yet.');
    expect(await committedFile(test.repo, 'code.txt', { from: 3, to: 3 })).toMatchObject({ from: 3, to: 3 });
  });

  it('copes with a cursor after the last line', async () => {
    const test = await file();
    expect(await committedFile(test.repo, 'code.txt', { from: 6, to: 6 })).toMatchObject({ from: 5, to: 5 });
  });

  it('reads names with spaces, quotes, non-ASCII and leading dashes', async () => {
    for (const name of ['a file.txt', "it's ü.txt", '-dash.txt', 'dir/[x].txt']) {
      const test = await file(name);
      await test.write(name, `new\n${lines}`);
      expect(await committedFile(test.repo, name, { from: 2, to: 2 }), name).toMatchObject({ path: name, from: 1 });
    }
  });

  it('uses the old name of a file that was renamed and staged', async () => {
    const test = await file();
    await test.git('mv', 'code.txt', 'other name.txt');
    expect(await committedFile(test.repo, 'other name.txt', { from: 2, to: 3 })).toMatchObject({ path: 'code.txt', from: 2, to: 3 });
  });

  it('leaves lines out for a file without them', async () => {
    const test = await TestRepo.create();
    await test.commitFile('picture.bin', Buffer.from([0, 1, 2, 3]), 'Add picture');
    await test.write('picture.bin', Buffer.from([0, 9, 9]));
    expect(await committedFile(test.repo, 'picture.bin', { from: 1, to: 1 })).not.toHaveProperty('from');
  });

  it('refuses a file that was never committed, and a project without commits', async () => {
    const test = await file();
    await test.write('new.txt', 'x\n');
    await expect(committedFile(test.repo, 'new.txt')).rejects.toThrow('“new.txt” isn’t committed yet.');
    const empty = await TestRepo.create({ commit: false });
    await empty.write('a.txt', 'x\n');
    await expect(committedFile(empty.repo, 'a.txt')).rejects.toThrow('nothing on a website yet');
  });

  it('is refused when the version doesn’t have the file', async () => {
    const test = await project();
    await expect(link(test, { kind: 'file', commit: await head(test), path: 'nope.txt' })).rejects.toThrow('isn’t a file in that version');
  });
});
