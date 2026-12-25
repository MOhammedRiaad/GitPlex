import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { FileChange, RepoState } from '../../src/shared/types';
import { commit, context, local, OID, repoState, tag } from '../helpers/state';

const older = { ...commit({ oid: OID('c'), subject: 'Older' }), inHead: true, containsHead: false };
const change = (path: string, mode = '100644', oldMode = mode) => ({ path, mode, oldMode, oid: OID('1') });
const file = (path: string, kind: FileChange['kind'] = 'modified'): FileChange => ({ path, kind });
const stashes = [{ oid: OID('5'), name: 'Newer', branch: 'main', date: 1 }, { oid: OID('6'), name: null, branch: 'topic', date: 1 }];

const plan = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  if (!result.ok) throw new Error(result.problem);
  return { ...result.operation.plan, ...result.operation, commands: result.operation.plan.steps.map((step) => step.command) };
};
const problem = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  return result.ok ? null : `${result.problem} ${result.suggestion ?? ''}`.trim();
};

describe('combining commits', () => {
  const request = { type: 'combineCommits' as const, commit: OID('c'), message: 'One\n\nMore' };
  const facts = (overrides: Partial<NonNullable<PlanContext['combining']>> = {}): Partial<PlanContext> => ({
    target: older,
    onMainLine: true,
    outgoing: { items: [commit()], total: 3 },
    combining: { oids: new Set([OID('a'), OID('b'), OID('c')]), authors: new Set(['Ada']), published: false, changesFiles: true, ...overrides },
  });

  it('says what it does, and how to get back', () => {
    const { commands, label, returnTo, warnings } = plan(request, {}, facts());
    expect(commands).toEqual([`git reset --quiet --soft ${OID('c')}`, "git commit --amend --quiet --no-verify --message 'One\n\nMore'"]);
    expect(label).toBe('Combine 3 commits into “One”');
    expect(returnTo).toBe(OID('a'));
    expect(warnings).toEqual(['“feature” keeps the old commits.']);
  });

  it('names other authors, up to a point', () => {
    const warning = (...authors: string[]) => plan(request, { refs: [local('main')] }, facts({ authors: new Set(['Ada', ...authors]) })).warnings[0];
    expect(warning('Grace')).toContain('although Grace made');
    expect(warning('Grace', 'Zoë')).toContain('although Grace and Zoë made');
    expect(warning('Grace', 'Zoë', 'Lin')).toContain('although Grace, Zoë and Lin made');
    expect(warning('Grace', 'Zoë', 'Lin', 'Bo')).toContain('although 4 others made');
  });

  it('warns about a remote, and stops for conflicts and other branches', () => {
    expect(plan(request, { refs: [tag('v1')] }, facts({ published: true })).warnings).toEqual([
      expect.stringContaining('force push'),
      '“v1” keeps the old commits.',
    ]);
    expect(problem(request, { conflicted: [file('a', 'conflicted')] }, facts())).toContain('conflicts');
    expect(problem(request, {}, { target: { ...older, inHead: false } })).toContain('Switch to its branch first.');
    expect(problem(request, { inProgress: 'merge' }, facts())).toContain('A merge is in progress.');
  });
});

describe('going back', () => {
  const request = { type: 'goBack' as const, commit: OID('c'), message: 'Back' };
  const facts = (...treeChanges: PlanContext['treeChanges']): Partial<PlanContext> => ({ target: older, treeChanges, outgoing: { items: [commit()], total: 1 } });

  it('counts what goes away', () => {
    expect(plan(request, {}, facts(change('a'))).summary).toContain('The 1 commit since then stays in the history');
    expect(plan(request, {}, { ...facts(change('a')), outgoing: { items: [], total: 30 } }).summary).toContain('The 30 commits since then stay');
    expect(plan(request, {}, { ...facts(change('a')), target: { ...older, subject: '' } }).label).toBe('Go back to “(no message)”');
  });

  it('says that other repositories stay as they are', () => {
    expect(plan(request, {}, facts(change('lib', '160000'))).warnings).toEqual([expect.stringContaining('lib is a repository of its own')]);
    expect(plan(request, {}, facts(change('lib', '160000'), change('old', '000000', '160000'))).warnings).toEqual([
      expect.stringContaining('lib, old are repositories of their own'),
    ]);
  });

  it('names a few of the edits in the way', () => {
    const names = ['1', '2', '3', '4', '5', '6', '7'];
    expect(problem(request, { unstaged: names.map((name) => file(name)) }, facts(...names.map((name) => change(name))))).toContain(
      'You have changes in 1, 2, 3, 4, 5 and 2 more, which this would replace.',
    );
  });
});

describe('the oldest commit of a copy without the others', () => {
  const cutOff = new Set([OID('c')]);
  const first = { ...older, parents: [] };

  it('only stops actions that need what came before it', () => {
    const said = 'is the oldest commit in this copy of the project';
    expect(problem({ type: 'revert', commit: OID('c') }, {}, { target: first, cutOff })).toContain(said);
    expect(problem({ type: 'revert', commit: OID('c') }, {}, { target: first })).toBeNull();
    expect(problem({ type: 'uncommit' }, {}, { headCommit: { ...first, published: true }, cutOff })).toContain(said);
    expect(problem({ type: 'revertCommits', commits: [OID('b'), OID('c')] }, {}, { reverting: [commit({ oid: OID('b') }), first], cutOff })).toContain(said);
    expect(problem({ type: 'revertCommits', commits: [OID('b')] }, {}, { reverting: [commit({ oid: OID('b') })], cutOff })).toBeNull();
    expect(problem({ type: 'createTag', name: 'v1', commit: OID('c'), message: '' }, {}, { target: first, cutOff })).toBeNull();
    expect(problem({ type: 'commit', message: 'x', amend: false, all: false }, { staged: [file('a')] }, { headCommit: { ...first, published: true }, cutOff })).toBeNull();
    expect(problem({ type: 'copyCommits', commits: [OID('c')] }, {}, { copying: null, cutOff })).not.toContain(said);
  });
});

describe('getting the full history', () => {
  const request = { type: 'getFullHistory' as const, branches: true };

  it('asks for the other branches only when they’re missing', () => {
    const commands = (everyBranch: boolean, branches = true) => plan({ ...request, branches }, { shallow: true }, { clone: { remote: 'origin', everyBranch } }).commands;
    expect(commands(false)).toEqual(["git remote set-branches origin '*'", 'git fetch --unshallow origin']);
    expect(commands(true)).toEqual(['git fetch --unshallow origin']);
    expect(commands(false, false)).toEqual(['git fetch --unshallow origin']);
  });

  it('works while something is in progress', () => {
    expect(problem(request, { shallow: true, inProgress: 'rebase' }, { clone: { remote: 'origin', everyBranch: true } })).toBeNull();
    expect(problem(request, { shallow: true }, { clone: { remote: '-x', everyBranch: true } })).toContain('starts with a dash');
    expect(problem(request, { shallow: true })).toContain('isn’t connected to a remote');
  });
});

describe('getting files out of a stash', () => {
  const request = { type: 'takeStashed' as const, stash: OID('6'), paths: ['a', 'new'] };
  const stashed = { different: ['a', 'new'], untracked: ['new'], unavailable: [], occupied: [] };

  it('knows where Git keeps new files', () => {
    const { commands, summary, title, label } = plan(request, { stashes }, { stashFiles: ['a', 'b', 'new'], stashed });
    expect(commands).toEqual(["git restore '--source=stash@{1}' --worktree -- a", "git restore '--source=stash@{1}^3' --worktree -- new"]);
    expect([title, label]).toEqual(['Get files out of a stash', 'Get 2 files from “Changes from topic”']);
    expect(summary).toContain('Puts 2 files back as they are in “Changes from topic”. The stash stays');
  });

  it('stops for a file with conflicts', () => {
    const facts = { stashFiles: ['a', 'new'], stashed };
    expect(problem(request, { stashes, conflicted: [file('a', 'conflicted')] }, facts)).toContain('still has conflicts');
    expect(problem(request, { stashes, conflicted: [file('z', 'conflicted')] }, facts)).toBeNull();
  });
});

describe('a branch from a stash', () => {
  it('lists only a few files in the way', () => {
    const occupied = ['1', '2', '3', '4', '5', '6'];
    const facts = { target: older, stashed: { different: [], untracked: occupied, unavailable: [], occupied } };
    expect(problem({ type: 'branchFromStash', stash: OID('5'), name: 'x' }, { stashes }, facts)).toContain('1, 2, 3, 4, 5 and 1 more.');
    expect(problem({ type: 'branchFromStash', stash: OID('5'), name: '' }, { stashes, refs: repoState().refs }, { ...facts, stashed: { ...facts.stashed, occupied: [] } })).not.toBeNull();
  });
});
