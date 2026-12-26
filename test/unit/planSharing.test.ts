import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { currentBranch } from '../../src/core/git/backup';
import { describeKept, keptAmong } from '../../src/core/git/kept';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import { readAddress, readNamed } from '../../src/core/operations/planPullRequest';
import type { FileChange, Remote, RepoState } from '../../src/shared/types';
import { commit, context, local, OID } from '../helpers/state';

const plan = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  if (!result.ok) throw new Error(result.problem);
  return { ...result.operation.plan, ...result.operation, commands: result.operation.plan.steps.map((step) => step.command) };
};
const problem = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  return result.ok ? null : `${result.problem} ${result.suggestion ?? ''}`.trim();
};
const file = (path: string, kind: FileChange['kind'] = 'modified', more: Partial<FileChange> = {}): FileChange => ({ path, kind, ...more });
const server = (name: string, url: string): Remote => ({ name, url, hasPassword: false, pushUrl: null });

describe('the number or link of a pull request', () => {
  it.each([
    ['12', '12', null],
    [' #12 ', '12', null],
    ['!12', '12', 'gitlab'],
    ['0012', '12', null],
    ['https://github.com/a/b/pull/12', '12', 'github'],
    ['HTTPS://GitHub.com/a/b/pull/12?w=1#x', '12', 'github'],
    ['https://codeberg.org/a/b/pulls/7/commits', '7', 'github'],
    ['https://gitlab.com/a/b/c/-/merge_requests/12', '12', 'gitlab'],
    ['https://gitlab.com/a/b/merge_requests/12', '12', 'gitlab'],
    ['https://bb.example/users/ada/repos/b/pull-requests/3/diff', '3', 'bitbucket'],
    ['https://dev.azure.com/o/p/_git/r/pullrequest/9', '9', 'azure'],
  ])('is understood in “%s”', (text, number, kind) => {
    expect(readNamed(text)).toMatchObject({ number, server: kind });
  });

  it.each(['', '0', '#', '-1', '1.5', '12 13', '--upload-pack=x', '12345678901', 'https://', 'https://github.com/a/b/issues/12', 'https://github.com/a/b/pull/0', 'https://github.com/a/b/pull/12x', 'ftp://github.com/a/b/pull/12', 'file:///a/b/pull/1'])(
    'isn’t taken from “%s”',
    (text) => {
      expect(readNamed(text)).toBeNull();
    },
  );

  it('only ever gives digits to Git', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.string(), fc.webUrl({ withFragments: true, withQueryParameters: true })), async (text) => {
        const named = readNamed(text);
        if (named) expect(named.number).toMatch(/^[1-9]\d*$/);
      }),
      { numRuns: 500 },
    );
  });

  it.each([
    ['https://github.com/Team/App.git', 'github.com', 'team/app'],
    ['https://ada@github.com/team/app/', 'github.com', 'team/app'],
    ['git@github.com:team/app.git', 'github.com', 'team/app'],
    ['work:team/app', 'work', 'team/app'],
    ['ssh://git@bb.example:7999/~ada/b.git', 'bb.example', '~ada/b'],
    ['https://bb.example/scm/key/b.git', 'bb.example', 'key/b'],
    ['git@ssh.dev.azure.com:v3/o/p%20q/r', 'ssh.dev.azure.com', 'o/p q/r'],
    ['https://dev.azure.com/o/p/_git/r', 'dev.azure.com', 'o/p/r'],
    ['https://gitlab.com/50%/x', 'gitlab.com', '50%/x'],
  ])('belongs to the project at %s', (address, host, project) => {
    expect(readAddress(address)).toEqual({ host, project });
  });

  it.each(['C:/projects/app', 'C:\\projects\\app', '../app', '/srv/app.git', 'file:///srv/app.git', '', 'https://'])('has no server at “%s”', (address) => {
    expect(readAddress(address)).toBeNull();
  });
});

describe('getting a pull request', () => {
  const get = (which: string, remote?: string) => ({ type: 'getPullRequest' as const, which, ...(remote ? { remote } : {}) });
  const github = { remotes: [server('origin', 'https://github.com/a/b.git')] };

  it('asks for what’s missing', () => {
    expect(problem(get(' '), {}, github)).toBe('Enter the number of the pull request, or paste its link.');
    expect(problem(get('main'), {}, github)).toContain('isn’t a number or a link');
    expect(problem(get('1'), { remotes: [] })).toContain('isn’t connected to a remote');
    expect(problem(get('1', 'gone'), {}, github)).toBe('There’s no remote named “gone”.');
    expect(problem(get('1'), { head: { ...context().state.head, oid: null } }, github)).toBe('This project has no commits yet. Pull first.');
  });

  it('knows that Bitbucket Cloud doesn’t have them', () => {
    expect(problem(get('1'), {}, { remotes: [server('origin', 'git@bitbucket.org:a/b.git')] })).toContain('Bitbucket Cloud');
    expect(problem(get('https://bitbucket.org/a/b/pull-requests/1'), {}, { remotes: [server('origin', 'git@bitbucket.org:a/b.git')] })).toContain('Bitbucket Cloud');
  });

  it('doesn’t mix up servers that have a project of the same name', () => {
    const remotes = [server('mirror', 'https://gitlab.com/a/b.git'), server('origin', 'git@github.com:a/b.git')];
    expect(plan(get('https://github.com/a/b/pull/1'), { remotes: ['mirror', 'origin'] }, { remotes }).commands[0]).toContain(' origin ');
    expect(plan(get('https://gitlab.com/a/b/-/merge_requests/1'), { remotes: ['mirror', 'origin'] }, { remotes }).commands[0]).toContain(' mirror refs/merge-requests/1/head:');
    expect(problem(get('https://other.example/a/b/pulls/1'), { remotes: ['mirror', 'origin'] }, { remotes })).toContain('belongs to “a/b”');
  });

  it('accepts a short name that someone gave a server', () => {
    expect(plan(get('https://github.com/a/b/pull/1'), {}, { remotes: [server('origin', 'work:a/b.git')] }).commands[0]).toContain(' origin ');
  });

  it('never passes an option to Git by way of a remote', () => {
    expect(problem(get('1', '-x'), { remotes: ['-x'] }, { remotes: [server('-x', 'https://github.com/a/b')] })).toContain('starts with a dash');
  });

  it('warns about commits that stay behind, and names in the way', () => {
    const orphans = { items: [commit()], total: 1 };
    expect(plan(get('1'), {}, { ...github, orphans })).toMatchObject({ risk: 'caution', commits: { total: 1 } });
    expect(problem(get('1'), { refs: [local('pr-1/x')] }, github)).toContain('pr-1');
  });

  it('says what Azure gives', () => {
    const { warnings, commands } = plan(get('1'), {}, { remotes: [server('origin', 'https://o@dev.azure.com/o/p/_git/r')] });
    expect(commands[0]).toContain('refs/pull/1/merge:');
    expect(warnings.join()).toContain('after merging');
  });
});

describe('keeping changes to yourself', () => {
  const keep = { type: 'keepToYourself' as const, path: 'conf', keep: true };

  it.each<[string, Partial<RepoState>, string]>([
    ['a hidden folder', { sparse: true }, 'Show all folders'],
    ['a submodule', { unstaged: [file('conf', 'modified', { submodule: true })] }, 'repository of its own'],
    ['a staged rename', { staged: [file('new', 'renamed', { origPath: 'conf' })] }, 'staged changes'],
    ['a deleted file', { unstaged: [file('conf', 'deleted')] }, 'no changes to keep'],
    ['a merge', { inProgress: 'merge' }, 'in progress'],
  ])('refuses with %s', (_, state, expected) => {
    expect(problem(keep, state)).toContain(expected);
  });

  it('finds files at a path, in it or above it', () => {
    const kept = ['a/b/c', 'conf', 'ab'];
    expect(keptAmong(kept, ['a'])).toEqual(['a/b/c']);
    expect(keptAmong(kept, ['a/b/'])).toEqual(['a/b/c']);
    expect(keptAmong(kept, ['a/b/c', 'conf'])).toEqual(['a/b/c', 'conf']);
    // A folder that takes the place of the file.
    expect(keptAmong(kept, ['conf/x'])).toEqual(['conf']);
    expect(keptAmong(kept, ['a/b/cd', 'con', 'config', 'x/conf'])).toEqual([]);
    expect(keptAmong([], ['a'])).toEqual([]);
  });

  it('agrees with a slower way to look', async () => {
    const path = fc.array(fc.constantFrom('a', 'b', 'ab'), { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/'));
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(path, { maxLength: 6 }), fc.array(path, { maxLength: 6 }), async (kept, paths) => {
        const slow = kept.filter((item) => paths.some((other) => `${item}/`.startsWith(`${other}/`) || `${other}/`.startsWith(`${item}/`)));
        expect(keptAmong(kept, paths)).toEqual(slow);
      }),
      { numRuns: 300 },
    );
  });

  it('names a few of many files', () => {
    expect(describeKept(['a', 'b', 'c', 'd', 'e', 'f', 'g']).problem).toBe('You keep your own version of a, b, c, d, e and 2 more, and this would change them.');
  });

  it('stops an action that would change one, and lets others through', () => {
    const inTheWay = { replaced: [], tooLarge: [], passed: [], kept: ['conf'] };
    expect(problem({ type: 'switchBranch', branch: 'feature' }, {}, { inTheWay })).toContain('own version of conf');
    // What’s wrong with the action itself matters more.
    expect(problem({ type: 'switchBranch', branch: 'gone' }, {}, { inTheWay })).toContain('no branch named');
  });
});

describe('a rebase that stopped at a commit', () => {
  const stopped = (state: Partial<RepoState> = {}, moved = false): Partial<RepoState> => ({ inProgress: 'rebase', editing: { subject: 'One', moved }, ...state });

  it('stages changes only when nothing is staged', () => {
    expect(plan({ type: 'continue' }, stopped({ unstaged: [file('a')] })).commands).toEqual(['git add --update', 'git rebase --continue']);
    expect(plan({ type: 'continue' }, stopped({ staged: [file('a')], unstaged: [file('new', 'untracked')] })).commands).toEqual(['git rebase --continue']);
    expect(plan({ type: 'continue' }, stopped({ unstaged: [file('new', 'untracked')] })).commands).toEqual(['git rebase --continue']);
    expect(plan({ type: 'continue' }, stopped({}, true)).commands).toEqual(['git rebase --continue']);
  });

  it('asks to commit changes after another commit', () => {
    for (const changes of [{ staged: [file('a')] }, { unstaged: [file('a')] }]) {
      expect(problem({ type: 'continue' }, stopped(changes, true))).toBe('You have changes that aren’t in a commit. Commit or discard them, then continue.');
    }
  });

  it('allows a commit, and says what undo does', () => {
    const request = { type: 'commit' as const, message: 'x', amend: false, all: false };
    expect(plan(request, stopped({ staged: [file('a')] })).undo.note).toContain('the whole rebase');
    expect(problem(request, { inProgress: 'rebase', staged: [file('a')] })).toContain('in progress');
  });
});

describe('a backup', () => {
  it('opens at the branch that was checked out, as far as the file says', () => {
    const branches = new Map([['side', OID('a')], ['main', OID('a')], ['other', OID('b')]]);
    expect(currentBranch({ head: OID('a'), branches })).toBe('main');
    expect(currentBranch({ head: OID('b'), branches })).toBe('other');
    expect(currentBranch({ head: OID('c'), branches })).toBeNull();
    expect(currentBranch({ head: null, branches })).toBe('main');
    expect(currentBranch({ head: null, branches: new Map() })).toBeNull();
  });
});
