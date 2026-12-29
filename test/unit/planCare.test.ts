import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { Identity, Remote, RepoState } from '../../src/shared/types';
import { commit, context, local, OID, remote, tag } from '../helpers/state';

const planned = (request: PlannableRequest, facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) => {
  const result = planOperation(request, context(state, facts));
  if (!result.ok) throw new Error(result.problem);
  return { ...result.operation, ...result.operation.plan };
};
const commands = (...args: Parameters<typeof planned>) => planned(...args).steps.map((step) => step.command);
const problem = (request: PlannableRequest, facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) => {
  const result = planOperation(request, context(state, facts));
  return result.ok ? null : result.problem;
};
const target = { ...commit({ oid: OID('c'), subject: 'Release' }), inHead: true, containsHead: false };
const one = { items: [commit()], total: 1 };
const edited = [{ path: 'a.txt', kind: 'modified' as const }];

describe('tags', () => {
  const create = (overrides = {}) => ({ type: 'createTag' as const, name: 'v1', commit: OID('c'), message: '', ...overrides });

  it('are created with or without a message', () => {
    expect(commands(create(), { target })).toEqual([`git tag v1 ${OID('c')}`]);
    expect(commands(create({ message: ' Hi ' }), { target })).toEqual([`git tag --annotate --message Hi v1 ${OID('c')}`]);
    expect(commands(create({ message: 'Hi' }), { target, signsTags: true })[0]).not.toContain('--no-sign');
    expect(commands(create(), { target, signsTags: true })).toEqual([`git tag --no-sign v1 ${OID('c')}`]);
    expect(problem(create())).toBe('That commit wasn’t found.');
  });

  it('warn when a branch has the same name', () => {
    expect(planned(create({ name: 'feature' }), { target }).warnings).toEqual([expect.stringContaining('also a branch')]);
  });

  it('suggest a push only when there’s somewhere to push to', () => {
    expect(planned(create(), { target }).doneMessage).toContain('To share it');
    expect(planned(create(), { target }, { remotes: [] }).doneMessage).toBe('Created v1.');
  });

  it('are deleted on the remote first', () => {
    const refs = [local('main'), tag('v1')];
    expect(commands({ type: 'deleteTag', tag: 'v1', onRemote: true }, {}, { refs })).toEqual([
      'git push origin --delete refs/tags/v1',
      'git tag --delete v1',
    ]);
    expect(planned({ type: 'deleteTag', tag: 'v1', onRemote: false }, {}, { refs })).toMatchObject({
      risk: 'safe',
      warnings: [expect.stringContaining('comes back when you fetch')],
    });
    expect(planned({ type: 'deleteTag', tag: 'v1' }, {}, { refs, remotes: [] }).warnings).toEqual([]);
    expect(problem({ type: 'deleteTag', tag: 'v1', onRemote: true }, {}, { refs, remotes: [] })).toContain('isn’t connected');
    expect(problem({ type: 'deleteTag', tag: 'gone' })).toContain('no tag named');
  });

  it('go to origin, or else to the first remote', () => {
    const refs = [tag('v1')];
    expect(commands({ type: 'pushTag', tag: 'v1' }, {}, { refs, remotes: ['a', 'origin'] })).toEqual(['git push origin refs/tags/v1']);
    expect(commands({ type: 'pushTag', tag: 'v1' }, {}, { refs, remotes: ['a', 'b'] })).toEqual(['git push a refs/tags/v1']);
    expect(problem({ type: 'pushTag', tag: 'v1' }, {}, { refs, remotes: [] })).toContain('isn’t connected');
    expect(problem({ type: 'pushTag', tag: 'v2' }, {}, { refs })).toContain('no tag named');
  });

  it('wait until a merge is finished, but pushing doesn’t', () => {
    expect(problem(create(), { target }, { inProgress: 'merge' })).toBe('A merge is in progress.');
    expect(problem({ type: 'pushTag', tag: 'v1' }, {}, { refs: [tag('v1')], inProgress: 'merge' })).toBeNull();
  });
});

describe('remotes', () => {
  const origin: Remote = { name: 'origin', url: 'https://example.com/a.git', hasPassword: false, pushUrl: null };
  const edit = (name: string, url: string) => ({ type: 'editRemote' as const, remote: 'origin', name, url });

  it('need a name and an address that work', () => {
    const add = (name: string, url: string) => problem({ type: 'addRemote', name, url });
    expect(add('origin', 'x')).toBe('A remote named “origin” already exists.');
    expect(add('a/b', 'x')).toBe('Remote names can’t contain a slash.');
    expect(add('a', ' ')).toBe('Enter the address of the repository.');
    expect(add('a', 'fd::17')).toBe('GitPlex doesn’t use this kind of address.');
    expect(add('a', 'C:\\work\\a')).toBeNull();
    expect(add('a', 'git@example.com:a/b.git')).toBeNull();
  });

  it('only run what changes', () => {
    const facts = { remotes: [origin] };
    expect(commands(edit('team', origin.url), facts)).toEqual(['git remote rename origin team']);
    expect(commands(edit('origin', 'https://example.com/b.git'), facts)).toEqual([
      'git remote set-url origin https://example.com/b.git',
    ]);
    expect(problem(edit('origin', origin.url), facts)).toBe('Nothing to change yet.');
    expect(problem(edit('a..b', origin.url), facts)).toContain('two dots');
    expect(problem(edit('origin', ''), facts)).toContain('Enter the address');
    expect(planned(edit('origin', 'https://a:b@example.com'), facts).warnings).toEqual([expect.stringContaining('password')]);
  });

  it('say what forgetting one means', () => {
    const remove = { type: 'removeRemote' as const, remote: 'origin' };
    expect(planned(remove, { remotes: [origin], orphans: { items: [commit()], total: 2 } }).warnings).toEqual([
      '“main” won’t be linked to a remote branch anymore.',
      '2 commits are only on its branches, so you won’t see them here anymore.',
    ]);
    expect(problem(remove)).toContain('no remote named');
  });

  it('protect what others pushed to a branch you delete', () => {
    const request = { type: 'deleteRemoteBranch' as const, branch: 'origin/a/b' };
    const refs = [local('mine', { upstream: 'origin/a/b' }), remote('origin/a/b', { oid: OID('e') })];
    const plan = planned(request, { orphans: one }, { refs });
    expect(plan.steps[0]!.command).toBe(
      `git push --force-with-lease=refs/heads/a/b:${OID('e')} origin --delete refs/heads/a/b`,
    );
    expect(plan.warnings).toEqual(['Your branch “mine” is linked to it.']);
    expect(problem(request, {}, { refs, remotes: [] })).toContain('no longer exists');
  });
});

describe('name and email', () => {
  const identity: Identity = { name: 'Ada', email: 'ada@example.com', own: false };
  const set = (overrides = {}) => ({ type: 'setIdentity' as const, name: 'Ada', email: 'ada@example.com', everywhere: true, ...overrides });

  it('have to look right', () => {
    expect(problem(set({ name: ' ' }))).toBe('Enter your name.');
    expect(problem(set({ email: '' }))).toBe('Enter your email address.');
    for (const name of ['-x', 'Ada <x>', 'a\nb']) expect(problem(set({ name }))).toContain('Names can’t');
    for (const email of ['ada', 'a b@c', '-x@y', '<a@b>', 'a@b@c']) expect(problem(set({ email }))).toContain('doesn’t look like');
  });

  it('replace the project’s own when they’re for everything', () => {
    expect(problem(set(), { identity })).toBe('That’s what Git uses already.');
    expect(commands(set({ name: 'Bo' }), { identity, ownSettings: new Set(['user.name', 'core.bare']) })).toEqual([
      'git config --global user.name Bo',
      'git config --global user.email ada@example.com',
      'git config --local --unset-all user.name',
    ]);
    expect(commands(set({ everywhere: false }), { identity })[0]).toBe('git config --local user.name Ada');
  });
});

describe('preferences', () => {
  it('use the newest way to show conflicts that Git knows', () => {
    const show = (enabled: boolean, gitVersion: [number, number, number]) =>
      commands({ type: 'setPreference', name: 'showOriginal', enabled }, { gitVersion })[0];
    expect(show(true, [2, 40, 0])).toBe('git config --global merge.conflictStyle zdiff3');
    expect(show(true, [2, 34, 0])).toBe('git config --global merge.conflictStyle diff3');
    expect(show(false, [2, 40, 0])).toBe('git config --global merge.conflictStyle merge');
  });
});

describe('moving a branch', () => {
  const move = (keep: 'staged' | 'unstaged' | 'uncommitted' | 'nothing') => ({ type: 'moveBranch' as const, commit: OID('c'), keep });

  it('is only dangerous when work gets lost', () => {
    const state = { unstaged: edited, staged: edited };
    expect(planned(move('nothing'), { target }, state)).toMatchObject({ risk: 'danger', files: { paths: ['a.txt'] } });
    expect(planned(move('nothing'), { target })).toMatchObject({ risk: 'caution' });
    expect(planned(move('uncommitted'), { target }, state)).toMatchObject({ risk: 'caution' });
    expect(planned(move('nothing'), { target }, { unstaged: [{ path: 'new', kind: 'untracked' }] })).toMatchObject({ risk: 'caution' });
  });

  it('counts what leaves and what joins', () => {
    const two = { items: [commit()], total: 2 };
    const plan = planned(move('staged'), { target, outgoing: two, incoming: one, orphans: two });
    expect(plan.summary).toContain('2 commits leave the branch. 1 commit joins it.');
    expect(plan.warnings).toEqual(['No other branch has these commits. Undo or Recover can bring them back.']);
    expect(planned(move('staged'), { target, outgoing: two, orphans: one }).warnings).toEqual([
      'No other branch has 1 of these commits. Undo or Recover can bring it back.',
    ]);
  });

  it('refuses in the middle of conflicts', () => {
    expect(problem(move('staged'), { target }, { conflicted: [{ path: 'a', kind: 'conflicted' }] })).toContain('conflicts');
    expect(problem(move('staged'), { target: null })).toContain('wasn’t found');
  });
});

it('ignored files can’t be deleted when the list changed', () => {
  const ignored = [
    { path: 'build/', isRepository: false },
    { path: 'dist/', isRepository: false },
    { path: 'a.log', isRepository: false },
  ];
  expect(problem({ type: 'deleteIgnored', paths: ['build/', 'gone'] }, { ignored })).toContain('Some of these files are gone');
  expect(planned({ type: 'deleteIgnored', paths: ['build/', 'dist/'] }, { ignored }).confirmLabel).toBe('Delete 2 folders');
  expect(planned({ type: 'deleteIgnored', paths: ['a.log'] }, { ignored })).toMatchObject({
    confirmLabel: 'Delete 1 file',
    steps: [{ command: 'git clean --force -d -X -- a.log' }],
  });
});
