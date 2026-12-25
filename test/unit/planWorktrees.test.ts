import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseWorktrees } from '../../src/core/git/worktrees';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import { defaultFolder, type FolderFacts, folderNameProblem } from '../../src/core/operations/planWorktrees';
import type { Worktree } from '../../src/shared/types';
import { commit, context, OID, repoState } from '../helpers/state';

const tree = (overrides: Partial<Worktree> = {}): Worktree => ({
  path: '/work/project-side',
  name: 'project-side',
  branch: 'feature',
  commit: OID('a'),
  main: false,
  current: false,
  locked: false,
  missing: false,
  ...overrides,
});
const folder = (overrides: Partial<FolderFacts> = {}): FolderFacts => ({
  path: '/work/project-side',
  exists: false,
  tree: null,
  changes: [],
  ignored: [],
  inProgress: null,
  ...overrides,
});
const result = (request: PlannableRequest, ctx: PlanContext) => {
  const planned = planOperation(request, ctx);
  return planned.ok ? planned.operation.plan : planned.problem;
};

describe('listing folders', () => {
  it('reads every kind, with either separator', () => {
    const output = [
      'worktree /repo.git\nbare',
      `worktree /work/a b\nHEAD ${OID('a')}\nbranch refs/heads/feature/x`,
      `worktree /work/c\nHEAD ${OID('b')}\ndetached\nlocked on a USB stick`,
      `worktree /work/d\nHEAD ${OID('0')}\nbranch refs/heads/new\nlocked\nprunable gitdir file points to non-existent location`,
      '',
    ].join('\n\n');
    const expected = [
      { path: '/repo.git', main: true, bare: true, branch: null, commit: null },
      { path: '/work/a b', main: false, bare: false, branch: 'feature/x', commit: OID('a'), locked: false, missing: false },
      { path: '/work/c', branch: null, commit: OID('b'), locked: true },
      { path: '/work/d', branch: 'new', commit: null, locked: true, missing: true },
    ];
    expect(parseWorktrees(output)).toMatchObject(expected);
    expect(parseWorktrees(output.replaceAll('\n', '\0'))).toMatchObject(expected);
    expect(parseWorktrees('')).toEqual([]);
  });
});

describe('names for folders', () => {
  it.each([
    ['feature/login', 'shop-feature-login'],
    ['fix: a "b"', 'shop-fix-a-b'],
    ['größe/日本', 'shop-größe-日本'],
    ['...', 'shop-copy'],
  ])('come from the branch %j', (branch, expected) => {
    expect(defaultFolder('shop', branch)).toBe(expected);
  });

  it('are always allowed', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 60 }), (branch) => {
        expect(folderNameProblem(defaultFolder('shop', branch))).toBeNull();
      }),
    );
  });

  it.each(['a/b', 'a\\b', '..', '.', 'a.', 'a ', 'C:', 'what?', 'a\u0000b', 'NUL', 'con.txt', 'x'.repeat(201)])('can’t be %j', (name) => {
    expect(folderNameProblem(name)).not.toBeNull();
  });
});

describe('adding a folder', () => {
  const add = { type: 'addWorktree', branch: 'feature', create: false, folder: '' } as const;

  it('opens an existing branch, or creates one', () => {
    expect(result(add, context({}, { folder: folder() }))).toMatchObject({
      risk: 'safe',
      steps: [{ command: 'git worktree add /work/project-side feature' }],
      undo: { available: false },
    });
    expect(result({ ...add, branch: 'new', create: true }, context({}, { folder: folder() }))).toMatchObject({
      steps: [{ command: 'git worktree add -b new /work/project-side' }],
    });
  });

  it.each([
    ['a missing branch', { ...add, branch: 'x' }, {}, {}, /no branch named/],
    ['the current branch', { ...add, branch: 'main' }, {}, {}, /open in this folder/],
    ['a branch that’s open', add, { worktrees: [tree()] }, {}, /already open/],
    ['a name that’s taken', { ...add, create: true }, {}, {}, /already/],
    ['a bad folder name', { ...add, folder: '../x' }, {}, {}, /only a name/],
    ['a folder that exists', add, {}, { exists: true }, /already something/],
    ['a repository without commits', add, { head: { ...repoState().head, oid: null } }, {}, /first commit/],
  ])('refuses %s', (_, request, state, facts, message) => {
    expect(result(request, context(state, { folder: folder(facts) }))).toMatch(message);
  });
});

describe('removing a folder', () => {
  const remove = { type: 'removeWorktree', path: '/work/project-side' } as const;
  const plan = (facts: Partial<FolderFacts>, more: Partial<PlanContext> = {}) =>
    result(remove, context({}, { folder: folder({ exists: true, tree: tree(), ...facts }), ...more }));

  it('is safe when nothing gets lost', () => {
    expect(plan({})).toMatchObject({ risk: 'safe', warnings: [], summary: expect.stringContaining('“feature” and its commits stay') });
    expect(plan({ tree: tree({ missing: true }) })).toMatchObject({ confirmLabel: 'Forget folder' });
  });

  it('says what can’t be brought back', () => {
    expect(plan({ ignored: ['.env'] })).toMatchObject({ risk: 'danger', files: { paths: ['.env'] } });
    const orphans = { items: [commit()], total: 2 };
    expect(plan({ tree: tree({ branch: null }) }, { orphans })).toMatchObject({
      risk: 'danger',
      warnings: ['You’ll lose 2 commits that no branch holds.'],
    });
  });

  it.each([
    ['an unknown folder', { tree: null }, /isn’t part/],
    ['the current folder', { tree: tree({ current: true }) }, /you’re in/],
    ['the main folder', { tree: tree({ main: true }) }, /holds the repository/],
    ['a locked folder', { tree: tree({ locked: true }) }, /locked/],
    ['unfinished work', { inProgress: 'rebase' }, /rebase is in progress/],
    ['uncommitted changes', { changes: ['a', 'b'] }, /2 files/],
  ])('refuses %s', (_, facts, message) => {
    expect(plan(facts)).toMatch(message);
  });
});

it('a branch that’s open in another folder can’t be switched to or deleted', () => {
  const ctx = context({ worktrees: [tree({ path: '/work/project', branch: 'main', current: true, main: true }), tree()] });
  expect(result({ type: 'switchBranch', branch: 'feature' }, ctx)).toMatch(/open in the folder “project-side”/);
  expect(result({ type: 'deleteBranch', branch: 'feature', force: false }, ctx)).toMatch(/open in the folder/);
});
