import { describe, expect, it } from 'vitest';
import { planOperation } from '../../src/core/operations/planner';
import { forkChoice, forkTarget } from '../../src/shared/fork';
import type { RepoState } from '../../src/shared/types';
import { commit, context, local, remote, repoState } from '../helpers/state';

const refs = [local('main', { upstream: 'origin/main' }), local('work'), remote('upstream/main'), remote('origin/main')];
const base: Partial<RepoState> = { remotes: ['origin', 'upstream'], refs };
const request = { type: 'updateFork', from: 'upstream', branch: 'main', push: true } as const;
const plan = (more: object = {}, state: Partial<RepoState> = {}, facts = {}) => {
  const result = planOperation({ ...request, ...more }, context({ ...base, ...state }, facts));
  return result.ok ? result.operation : result;
};
const commands = (result: ReturnType<typeof plan>) => ('plan' in result ? result.plan.steps.map(({ command }) => command) : result);

describe('what a fork is most likely about', () => {
  it.each([
    [['origin', 'upstream'], refs, { from: 'upstream', branch: 'main' }],
    [['me', 'upstream'], refs, { from: 'upstream', branch: 'main' }],
    [['origin', 'boss'], refs, { from: 'boss', branch: 'main' }],
    [['upstream', 'origin'], [local('master'), local('develop'), remote('upstream/develop')], { from: 'upstream', branch: 'develop' }],
    [['origin', 'upstream'], [local('main'), local('odd')], { from: 'upstream', branch: 'main' }],
    [['origin', 'upstream'], [local('odd')], { from: 'upstream', branch: 'odd' }],
    [['origin'], refs, null],
  ])('with %j', (remotes, known, expected) => {
    expect(forkChoice(repoState({ remotes, refs: known, head: { ...repoState().head, branch: 'odd' } }))).toEqual(expected);
  });

  it('is nothing without a branch', () => {
    expect(forkChoice(repoState({ remotes: ['a', 'b'], refs: [], head: { ...repoState().head, branch: null } }))).toBeNull();
  });

  it('knows where your own copy is', () => {
    expect(forkTarget(['upstream', 'origin', 'mine'], 'upstream', local('main', { upstream: 'mine/main' }))).toBe('mine');
    expect(forkTarget(['upstream', 'origin'], 'upstream', local('main', { upstream: 'upstream/main' }))).toBe('origin');
    expect(forkTarget(['a', 'b'], 'a', undefined)).toBe('b');
    expect(forkTarget(['a'], 'a', undefined)).toBeNull();
  });
});

describe('updating a fork', () => {
  it('moves the current branch and sends it on', () => {
    const result = plan({}, { unstaged: [{ path: 'a', kind: 'modified' }] }, { fork: { ahead: 0, incoming: { items: [commit()], total: 1 } } });
    expect(commands(result)).toEqual([
      'git fetch upstream +refs/heads/main:refs/remotes/upstream/main',
      'git merge --ff-only refs/remotes/upstream/main',
      'git push origin refs/heads/main:refs/heads/main',
    ]);
    expect(result).toMatchObject({
      doneMessage: 'main has everything from upstream/main, and so does origin.',
      plan: { risk: 'safe', warnings: [], undo: { available: true, note: expect.stringContaining('What went to “origin” stays there') as string }, commits: { total: 1 } },
    });
    expect(result).toMatchObject({ plan: { summary: expect.stringMatching(/1 commit at the last fetch.*uncommitted changes come along/) as string } });
  });

  it('leaves the files alone for another branch', () => {
    const result = plan({ push: false }, { head: { ...repoState().head, branch: 'work' } });
    expect(commands(result)).toEqual(['git fetch upstream refs/heads/main:refs/heads/main']);
    expect(result).toMatchObject({ doneMessage: 'main has everything from upstream/main.', plan: { summary: expect.stringContaining('your files don’t change') as string } });
  });

  it('warns about commits of your own, which can also be on their way there', () => {
    expect(plan({}, {}, { fork: { ahead: 2, incoming: { items: [], total: 0 } } })).toMatchObject({
      plan: { risk: 'caution', warnings: [expect.stringMatching(/2 commits that “upstream\/main” didn’t have.*they’re yours.*Move them/)] },
    });
    expect(plan({}, {}, { fork: { ahead: 1, incoming: { items: [], total: 0 } } })).toMatchObject({ plan: { warnings: [expect.stringMatching(/1 commit .*it’s yours.*Move it/)] } });
  });

  it.each([
    [{}, { remotes: ['origin'] }, 'This needs two remotes'],
    [{ from: 'none' }, {}, 'There’s no remote named “none”'],
    [{ from: '-x' }, { remotes: ['origin', '-x'] }, 'starts with a dash'],
    [{}, { remotes: ['-o', 'upstream'], refs: [local('main'), remote('upstream/main')] }, 'won’t push to it'],
    [{ branch: 'none' }, {}, 'There’s no branch named “none”'],
    [{}, { inProgress: 'merge' as const }, 'merge'],
  ])('refuses %j with %j', (more, state, problem) => {
    expect(plan(more, state)).toMatchObject({ ok: false, problem: expect.stringContaining(problem) as string });
  });
});
