import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

let local: TestRepo;
let remote: TestRepo;
let author: TestRepo;

/** Publishes a branch the way servers show pull requests. */
async function publish(ref: string, content: string, options: string[] = []): Promise<string> {
  const oid = await author.commitFile('feature.txt', content, `Feature: ${content.trim()}`);
  await author.git('push', '--quiet', ...options, 'origin', `HEAD:${ref}`);
  return oid;
}

beforeEach(async () => {
  ({ local, remote } = await TestRepo.withRemote());
  author = await TestRepo.clone(remote);
  await author.git('switch', '--quiet', '--create', 'feature');
});

/** The address that a server would have. Git still gets everything from the folder. */
async function pretend(address: string, name = 'origin') {
  await local.git('config', `url.${remote.root.replaceAll('\\', '/')}.insteadOf`, address);
  await local.git('remote', 'set-url', name, address);
}

const get = (which: string, name?: string): OperationRequest => ({ type: 'getPullRequest', which, ...(name ? { remote: name } : {}) });

describe('getting a pull request', () => {
  it('downloads it to a branch of its own, and can be undone', async () => {
    const oid = await publish('refs/pull/12/head', 'one\n');
    const planned = await local.plan(get('12'));
    expect(planned).toMatchObject({
      ok: true,
      plan: {
        title: 'Get pull request 12',
        steps: [{ command: 'git fetch --no-tags origin refs/pull/12/head:refs/heads/pr-12' }, { command: 'git switch --no-overwrite-ignore pr-12' }],
        warnings: ['Someone else wrote this. Look at it before you run it.'],
      },
    });
    const before = await local.fingerprint();
    await local.performOk(get('#12'));
    expect(await local.git('rev-parse', 'HEAD')).toBe(oid);
    expect(await local.git('branch', '--show-current')).toBe('pr-12');
    const after = await local.fingerprint();
    await local.performOk({ type: 'undo' });
    expect(await local.fingerprint()).toBe(before);
    await local.performOk({ type: 'redo' });
    expect(await local.fingerprint()).toBe(after);
  });

  it.each([
    ['https://github.com/team/app.git', 'https://github.com/Team/App/pull/12/files#diff', 'refs/pull/12/head', 'pr-12'],
    ['git@github.com:team/app.git', 'https://github.com/team/app/pull/12', 'refs/pull/12/head', 'pr-12'],
    ['https://codeberg.org/team/app.git', 'https://codeberg.org/team/app/pulls/12', 'refs/pull/12/head', 'pr-12'],
    ['git@gitlab.com:team/sub/app.git', 'https://gitlab.com/team/sub/app/-/merge_requests/12/diffs', 'refs/merge-requests/12/head', 'mr-12'],
    ['https://gitlab.com/team/app.git', '12', 'refs/merge-requests/12/head', 'mr-12'],
    ['https://git.company.example/team/app.git', '!12', 'refs/merge-requests/12/head', 'mr-12'],
    ['ssh://git@bitbucket.company.example:7999/team/app.git', 'https://bitbucket.company.example/projects/TEAM/repos/app/pull-requests/12/overview', 'refs/pull-requests/12/from', 'pr-12'],
    ['git@ssh.dev.azure.com:v3/org/my%20project/app', 'https://dev.azure.com/org/my%20project/_git/app/pullrequest/12', 'refs/pull/12/merge', 'pr-12'],
  ])('finds it for %s with %s', async (address, which, ref, branch) => {
    const oid = await publish(ref, 'one\n');
    await pretend(address);
    await local.performOk(get(which));
    expect(await local.git('rev-parse', branch)).toBe(oid);
  });

  it('refuses a link to another project, which would get something else with that number', async () => {
    await publish('refs/pull/12/head', 'one\n');
    await pretend('https://github.com/me/app.git');
    expect(await local.plan(get('https://github.com/team/app/pull/12'))).toEqual({
      ok: false,
      problem: 'That pull request belongs to “team/app”, and this project isn’t connected to it.',
      suggestion: 'Connect to it under Project setup first.',
    });
    await local.git('remote', 'add', 'upstream', 'https://github.com/team/app.git');
    expect(await local.plan(get('https://github.com/team/app/pull/12'))).toMatchObject({ ok: true, plan: { steps: [{ command: expect.stringContaining('--no-tags upstream refs/pull/12/head') }, {}] } });
    // Without a link, the original project is the likely one, and the user can choose another.
    expect(await local.plan(get('12'))).toMatchObject({ ok: true, plan: { steps: [{ command: expect.stringContaining(' upstream ') }, {}] } });
    expect(await local.plan(get('12', 'origin'))).toMatchObject({ ok: true, plan: { steps: [{ command: expect.stringContaining(' origin ') }, {}] } });
  });

  it('gets newer commits, from another branch and from its own', async () => {
    await publish('refs/pull/12/head', 'one\n');
    await local.performOk(get('12'));
    const second = await publish('refs/pull/12/head', 'two\n');
    expect(await local.plan(get('12'))).toMatchObject({ ok: true, plan: { title: 'Update pull request 12', steps: [{ command: 'git pull --ff-only --no-tags origin refs/pull/12/head' }] } });
    await local.performOk(get('12'));
    expect(await local.git('rev-parse', 'HEAD')).toBe(second);
    await local.git('switch', '--quiet', 'main');
    const third = await publish('refs/pull/12/head', 'three\n');
    await local.performOk(get('12'));
    expect(await local.git('rev-parse', 'HEAD')).toBe(third);
  });

  it('keeps your own commits when the author changed the history', async () => {
    await publish('refs/pull/12/head', 'one\n');
    await local.performOk(get('12'));
    const mine = await local.commitFile('mine.txt', 'mine\n');
    await author.git('reset', '--quiet', '--hard', 'HEAD~1');
    await publish('refs/pull/12/head', 'other\n', ['--force']);
    const expected = { status: 'failed', message: expect.stringContaining('has other commits'), suggestion: 'Rename or delete that branch, then get it again.' };
    expect(await local.perform(get('12'))).toMatchObject(expected);
    await local.git('switch', '--quiet', 'main');
    expect(await local.perform(get('12'))).toMatchObject(expected);
    expect(await local.git('rev-parse', 'pr-12')).toBe(mine);
    expect(await local.git('branch', '--show-current')).toBe('main');
  });

  it('says so when there’s nothing with that number', async () => {
    const before = await local.fingerprint();
    expect(await local.perform(get('99'))).toMatchObject({ status: 'failed', message: 'The remote has nothing with that number.', suggestion: expect.stringContaining('paste the whole link') });
    expect(await local.fingerprint()).toBe(before);
  });

  it('never replaces a file that Git ignores, and doesn’t lose edits', async () => {
    await publish('refs/pull/12/head', 'theirs\n');
    await local.write('.git/info/exclude', 'feature.txt\n');
    await local.write('feature.txt', 'precious\n');
    expect(await local.perform(get('12'))).toMatchObject({ status: 'failed' });
    expect(await local.read('feature.txt')).toBe('precious\n');
    expect(await local.git('branch', '--show-current')).toBe('main');
  });

  it('doesn’t bring tags along', async () => {
    await publish('refs/pull/12/head', 'one\n');
    await author.git('tag', 'theirs');
    await author.git('push', '--quiet', 'origin', 'theirs');
    await local.performOk(get('12'));
    expect(await local.git('tag')).toBe('');
  });

  it('refuses while its branch is open in another folder', async () => {
    await publish('refs/pull/12/head', 'one\n');
    await local.performOk(get('12'));
    await local.git('switch', '--quiet', 'main');
    await local.performOk({ type: 'addWorktree', branch: 'pr-12', create: false, folder: '' });
    expect(await local.plan(get('12'))).toMatchObject({ ok: false, problem: expect.stringContaining('is open in the folder') });
  });
});
