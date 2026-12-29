import { describe, expect, it } from 'vitest';
import type { PastFacts } from '../../src/core/git/pastFile';
import type { PlanContext } from '../../src/core/operations/context';
import { cleanPath, pathProblem } from '../../src/core/operations/planPastFile';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { RepoState } from '../../src/shared/types';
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

describe('a path that someone typed', () => {
  it.each([
    [' ./a/b/ ', 'a/b'],
    ['.\\a\\b.txt', 'a/b.txt'],
    ['././a', 'a'],
    ['.env', '.env'],
    ['..env/x', '..env/x'],
  ])('is cleaned up: %s', (typed, path) => {
    expect(cleanPath(typed)).toBe(path);
    expect(pathProblem(path)).toBeNull();
  });

  it.each(['', '../a', 'a/../b', 'a/./b', 'a//b', '/etc/passwd', 'C:/a', 'c:a', '.git/config', '.GIT', 'a\nb'])('is refused: %j', (path) => {
    expect(pathProblem(cleanPath(path))).not.toBeNull();
  });
});

describe('removing a file from the history', () => {
  const request = { type: 'removeFromHistory' as const, path: 'a.env', ignore: false };
  const past = (overrides: Partial<PastFacts> = {}): PastFacts => ({
    rebuild: {
      path: 'a.env',
      commits: [{ oid: OID('c'), parents: [] }, { oid: OID('a'), parents: [OID('c')] }],
      dropped: new Set(),
      tips: [{ name: 'refs/heads/main', oid: OID('a'), commit: OID('a') }],
    },
    changes: [OID('c')],
    folder: false,
    otherNames: [],
    published: false,
    tracked: [],
    keepers: { stashes: [], folders: [] },
    ...overrides,
  });
  const ignoring = { file: '.gitignore', content: null, unusable: null, hasRule: false, tracked: [], all: [], nested: false };

  it('shows the commands that it runs, with what this version of Git knows', () => {
    const facts = { past: past({ tracked: ['a.env'] }), outgoing: { items: [commit()], total: 1 } };
    expect(plan(request, {}, facts).commands).toEqual([
      'git fast-import --quiet --date-format=raw-permissive',
      'git update-index --force-remove -z --stdin',
      "git update-ref -m 'gitplex: remove a file from the history' --stdin -z",
    ]);
    expect(plan(request, {}, { ...facts, gitVersion: [2, 25, 0] }).commands[0]).toBe('git fast-import --quiet --date-format=raw');
    expect(plan(request, {}, { past: past() }).commands).toHaveLength(2);
  });

  it('names what else on this computer keeps the file', () => {
    const stash = (name: string | null) => ({ oid: OID('d'), name, branch: 'main', date: 1 });
    const text = (stashes: (string | null)[], folders: string[] = []) =>
      plan(request, {}, { past: past({ keepers: { stashes: stashes.map(stash), folders } }) }).warnings.join('\n');
    expect(text([])).not.toMatch(/stash|without a branch/);
    expect(text(['Idea'])).toContain('A stash still has it (“Idea”), and this doesn’t change stashes.');
    expect(text(['Idea', null])).toContain('2 stashes still have it, and');
    expect(text([], ['copy'])).toContain('“copy” is a folder of this project that is at a commit with this file');
    expect(text([], ['a', 'b', 'c', 'd', 'e', 'f'])).toContain('“e” and 1 more are folders');
    const nothing = { rebuild: { path: 'a.env', commits: [], dropped: new Set<string>(), tips: [] }, changes: [] };
    expect(problem(request, {}, { past: past({ ...nothing, keepers: { stashes: [stash('Idea')], folders: [] } }) })).toMatch(/^No branch or tag has “a\.env”, but a stash still has it \(“Idea”\)\./);
    expect(problem(request, {}, { past: past(nothing) })).toMatch(/^No commit has/);
  });

  it('says that passwords have to change, and how the old commits stay', () => {
    const text = (facts: Partial<PastFacts>) => plan(request, {}, { past: past(facts) }).warnings.join('\n');
    expect(text({})).toContain('change that password too');
    expect(text({})).toContain('They don’t get pushed.');
    expect(text({})).not.toContain('counts as new');
    expect(text({ tracked: ['a.env'] })).toContain('counts as new');
    expect(text({ published: true })).toContain('change that password first');
    expect(text({ otherNames: ['b', 'c'] })).toContain('also called “b”, “c”');
    const tagged = { ...past().rebuild, tips: [{ name: 'refs/tags/v1', oid: OID('a'), commit: OID('a') }] };
    expect(text({ published: true, rebuild: tagged })).toContain('Tags on the remote stay as they are');
    expect(text({ rebuild: tagged })).not.toContain('Tags on the remote');
  });

  it('adds a rule only when there isn’t one', () => {
    const ignore = { ...request, ignore: true };
    expect(plan(ignore, {}, { past: past(), ignoring }).writes).toEqual({ path: '.gitignore', content: Buffer.from('/a.env\n') });
    expect(plan(ignore, {}, { past: past({ folder: true }), ignoring }).writes!.content.toString()).toBe('/a.env/\n');
    expect(plan(ignore, {}, { past: past(), ignoring: { ...ignoring, hasRule: true } }).writes).toBeUndefined();
    expect(problem(ignore, {}, { past: past(), ignoring: { ...ignoring, unusable: 'link' } })).toContain('can’t add a line');
    expect(problem(ignore, {}, { past: past(), ignoring: { ...ignoring, unusable: 'link', hasRule: true } })).toBeNull();
  });

  it('stops for conflicts, other actions and commits that aren’t here', () => {
    expect(problem(request, { conflicted: [{ path: 'x', kind: 'conflicted' }] }, { past: past() })).toContain('conflicts');
    expect(problem(request, { inProgress: 'merge' }, { past: past() })).toContain('A merge is in progress.');
    expect(problem(request, {}, { past: past(), cutOff: new Set([OID('c')]) })).toContain('Get the full history first.');
    expect(problem({ ...request, path: '' })).toBe('Enter the name of a file or folder.');
    expect(problem(request, {}, {})).toBe('There are no commits yet.');
  });

  it('names the checked-out commit when there’s no branch', () => {
    const rebuild = { ...past().rebuild, tips: [{ name: 'HEAD', oid: OID('a'), commit: OID('a') }] };
    const head = { branch: null, oid: OID('a'), upstream: null, ahead: 0, behind: 0, upstreamGone: false };
    expect(plan(request, { head }, { past: past({ rebuild }) }).files?.paths).toEqual(['the commit you’re at']);
  });
});

describe('a merge where one side wins', () => {
  const merge = { type: 'merge' as const, source: 'feature', strategy: 'auto' as const, prefer: 'theirs' as const };
  const target = { ...commit({ oid: OID('d') }), inHead: false, containsHead: false };
  const facts = { target, incoming: { items: [commit()], total: 2 } };

  it('says who wins, and in which files', () => {
    const result = plan(merge, {}, { ...facts, predictedConflicts: ['a.txt'] });
    expect(result.commands).toEqual(['git merge -X theirs --no-edit feature']);
    expect(result.summary).toContain('the version from “feature” wins');
    expect(result).toMatchObject({ risk: 'caution', files: { heading: 'Files where “feature” wins', paths: ['a.txt'] } });
    expect(plan({ ...merge, prefer: 'ours' }, {}, facts).summary).toContain('the version from “main” wins');
  });

  it('is an ordinary merge when nothing clashes or there’s only one side', () => {
    expect(plan(merge, {}, { ...facts, predictedConflicts: [] })).toMatchObject({ risk: 'safe', warnings: [] });
    const forward = plan(merge, {}, { ...facts, target: { ...target, containsHead: true }, predictedConflicts: [] });
    expect(forward.commands).toEqual(['git merge feature']);
    expect(forward.summary).not.toContain('wins');
  });
});

describe('co-authors', () => {
  it('have to be people that Git can write down', () => {
    const request = { type: 'commit' as const, message: 'x', amend: false, all: false };
    const staged = { staged: [{ path: 'a', kind: 'modified' as const }] };
    expect(problem({ ...request, coAuthors: [{ name: 'A <b', email: 'a@b' }] }, staged)).toContain('can’t start with a dash');
    expect(problem({ ...request, coAuthors: [{ name: 'A', email: 'nobody' }] }, staged)).toContain('email address');
    expect(plan({ ...request, coAuthors: [{ name: 'A', email: 'a@b' }] }, staged).commands).toEqual(["git commit --message 'x\n\nCo-authored-by: A <a@b>'"]);
    expect(plan(request, { ...staged, refs: [local('main')] }).commands).toEqual(['git commit --message x']);
  });
});
