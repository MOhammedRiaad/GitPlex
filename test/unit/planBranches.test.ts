import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { identityProblem } from '../../src/core/operations/planAuthor';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { CommitSummary, InProgressKind, Ref, RepoState } from '../../src/shared/types';
import { commit, context, local, OID, remote, repoState, tag } from '../helpers/state';

function accepted(request: PlannableRequest, ctx: PlanContext) {
  const planned = planOperation(request, ctx);
  if (!planned.ok) throw new Error(`Refused: ${planned.problem}`);
  return planned.operation;
}
function refused(request: PlannableRequest, ctx: PlanContext) {
  const planned = planOperation(request, ctx);
  if (planned.ok) throw new Error('Accepted.');
  return `${planned.problem} ${planned.suggestion ?? ''}`;
}
const refs = (...others: Ref[]): Partial<RepoState> => ({ refs: [...repoState().refs, ...others] });
const noCommits = { head: { ...repoState().head, oid: null } };
const edited = { path: 'a.txt', kind: 'modified' as const };

describe('cleaning up branches', () => {
  const clean = { type: 'deleteBranches', branches: ['feature', 'old'] } as const;
  const request = { ...clean, branches: [...clean.branches] };

  it('is safe while something else holds the commits', () => {
    const { plan, label } = accepted(request, context(refs(local('old', { upstream: 'origin/old' }))));
    expect(plan).toMatchObject({
      risk: 'safe',
      summary: 'Deletes 2 branches. All of their commits are still on another branch or tag.',
      warnings: ['One of them is still on the remote. This only deletes your own copy.'],
      undo: { available: true },
      confirmLabel: 'Delete 2 branches',
    });
    expect(label).toBe('Delete 2 branches');
  });

  it('shows what would only be left in the restore point', () => {
    const orphans = { items: [commit()], total: 1 };
    const both = refs(local('old', { upstream: 'origin/old' }), local('older', { upstream: 'origin/older' }));
    expect(accepted({ ...request, branches: ['old', 'older'] }, context(both, { orphans })).plan).toMatchObject({
      risk: 'danger',
      summary: 'Deletes 2 branches, including 1 commit that exists nowhere else.',
      commits: { total: 1 },
      warnings: [expect.stringContaining('2 of them are still on the remote')],
    });
    expect(accepted({ ...request, branches: ['feature', 'feature'] }, context({}, { orphans: { ...orphans, total: 3 } })).plan.summary).toBe(
      'Deletes 1 branch, including 3 commits that exist nowhere else.',
    );
  });

  it('refuses a name that Git takes for an option', () => {
    expect(refused({ ...request, branches: ['-x'] }, context(refs(local('-x'))))).toMatch(/starts with a dash/);
  });
});

describe('updating a branch from its remote', () => {
  const update = { type: 'updateBranch', branch: 'feature' } as const;
  const linked = (overrides: Partial<Ref> = {}) => ({
    refs: [local('main'), local('feature', { upstream: 'origin/their/feature', ...overrides })],
  });

  it('names both sides in full, because a tag could have the same name', () => {
    const { plan } = accepted(update, context(linked({ behind: 3 })));
    expect(plan.steps.map((step) => step.command)).toEqual(['git fetch origin refs/heads/their/feature:refs/heads/feature']);
    expect(plan.summary).toContain('(3 at the last fetch)');
    expect(accepted(update, context(linked())).plan.summary).not.toContain('last fetch');
  });

  it.each<[string, Partial<RepoState>, RegExp]>([
    ['it has commits of its own', linked({ ahead: 2, behind: 1 }), /2 commits of its own.*pull/],
    ['the remote branch is gone', linked({ upstreamGone: true }), /no longer exists/],
    ['it follows a local branch', linked({ upstream: 'main' }), /isn’t on a remote/],
    ['the remote looks like an option', { ...linked({ upstream: '-x/feature' }), remotes: ['-x'] }, /starts with a dash/],
    ['a merge is going on', { ...linked(), inProgress: 'merge' as InProgressKind }, /merge is in progress/],
  ])('refuses when %s', (_, state, reason) => {
    expect(refused(update, context(state))).toMatch(reason);
  });
});

describe('linking to a remote branch', () => {
  const link = (upstream: string | null, branch = 'feature') => ({ type: 'setUpstream' as const, branch, upstream });

  it('can be done at any time, and doesn’t need a restore point', () => {
    const { plan, restorePoint } = accepted(link('origin/main'), context({ inProgress: 'rebase' }));
    expect(plan.steps[0]!.command).toBe('git branch --set-upstream-to=origin/main feature');
    expect(restorePoint).toBe(false);
  });

  it('uses the full name when a tag has the same one', () => {
    const state = refs(remote('origin/x'), tag('origin/x'));
    expect(accepted(link('origin/x'), context(state)).plan.steps[0]!.command).toContain('=refs/remotes/origin/x');
  });

  it('refuses names that Git takes for an option, and links that are there', () => {
    expect(refused(link('origin/main', '-x'), context(refs(local('-x'))))).toMatch(/starts with a dash/);
    expect(refused(link('origin/main', 'main'), context())).toMatch(/already/);
  });
});

describe('copying several commits', () => {
  const [one, two] = [commit({ oid: OID('1'), subject: 'One' }), commit({ oid: OID('2'), subject: '' })];
  const copy = { type: 'copyCommits' as const, commits: [two.oid, one.oid] };
  const facts = (found: CommitSummary[] = [one, two], present: string[] = []) => ({ copying: { found, present: new Set(present) } });

  it('goes by age, and leaves out empty results where Git can', () => {
    const steps = (gitVersion: [number, number, number]) => accepted(copy, context({}, { ...facts(), gitVersion })).plan.steps[0]!.command;
    expect(steps([2, 44, 0])).toBe(`git cherry-pick ${one.oid} ${two.oid}`);
    expect(steps([2, 45, 0])).toBe(`git cherry-pick --empty=drop ${one.oid} ${two.oid}`);
  });

  it('shows the first twenty', () => {
    const many = Array.from({ length: 30 }, (_, index) => commit({ oid: index.toString(16).padStart(40, '0') }));
    const { plan } = accepted({ ...copy, commits: many.map(({ oid }) => oid) }, context({}, facts(many)));
    expect(plan.commits).toMatchObject({ items: { length: 20 }, total: 30 });
  });

  it('refuses what can’t be copied', () => {
    expect(refused(copy, context(noCommits, facts()))).toMatch(/first commit/);
    expect(refused(copy, context())).toMatch(/wasn’t found/);
    expect(refused(copy, context({}, facts([one, two], [two.oid])))).toMatch(/“main” already has “\(no message\)”/);
    const detached = { head: { ...repoState().head, branch: null } };
    expect(refused(copy, context(detached, facts([one, two], [one.oid])))).toMatch(/^the current commit already has “One”/);
  });
});

describe('changing the author', () => {
  const target = { ...commit({ oid: OID('1'), parents: [OID('0')] }), inHead: true, containsHead: false };
  const newer = [commit({ oid: OID('2'), author: 'Bob' }), commit({ oid: OID('3'), subject: '' })];
  const change = { type: 'changeAuthor' as const, commit: OID('1'), name: " O'Neil ", email: ' o@x.org ', newer: false };

  it('gives a shell the name in quotes, and shows the lines it runs', () => {
    const { plan, script, returnTo } = accepted(change, context({}, { target, range: newer }));
    expect(script!.todo).toEqual([
      `pick ${OID('1')}`,
      `exec git commit --amend --only --no-edit --no-verify --allow-empty '--author=O'\\''Neil <o@x.org>'`,
      `pick ${OID('2')}`,
      `pick ${OID('3')}`,
    ]);
    expect(plan.todo![1]).toBe(script!.todo[1]);
    expect(plan.steps[0]!.command).toBe(`git rebase --interactive ${OID('0')}`);
    expect(returnTo).toBe(OID('a'));
  });

  it('keeps commits without changes or a message, also with old versions of Git', () => {
    const { plan, script } = accepted({ ...change, newer: true }, context({}, { target, range: newer, gitVersion: [2, 25, 0] }));
    expect(plan.steps[0]!.command).toBe(`git rebase --interactive --keep-empty ${OID('0')}`);
    expect(script!.todo.filter((line) => line.startsWith('exec'))).toHaveLength(2);
    expect(script!.todo.at(-1)).toContain('--allow-empty-message');
    expect(plan.summary).toBe('Makes 2 commits say they’re from O\'Neil <o@x.org>. Messages, dates and files stay. Newer commits are built again on top.');
  });

  it('refuses commits that are too far back, and uncommitted changes that would get in the way', () => {
    const many = Array.from({ length: 201 }, () => commit());
    expect(refused(change, context({}, { target, range: many }))).toMatch(/too far back/);
    expect(refused(change, context({ unstaged: [edited] }, { target, range: newer }))).toMatch(/aren’t committed/);
    // Only the latest commit gets replaced, so files don’t matter.
    const head = { ...target, oid: OID('a') };
    expect(accepted({ ...change, commit: OID('a') }, context({ staged: [edited] }, { target: head })).plan.steps[0]!.command).toBe(
      `git commit --amend --only --no-edit --no-verify --allow-empty '--author=O'\\''Neil <o@x.org>'`,
    );
    expect(refused(change, context(noCommits, { target }))).toMatch(/wasn’t found/);
  });

  it('never lets a name or an address leave its line or its place', async () => {
    const part = fc.string({ unit: fc.constantFrom('a', 'b', 'c', 'd', 'e', 'é', 'ü', 'x', 'y', 'z', '.', ' ', '-', '<', '>', '@', '\n', '\r', '\0', "'"), minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.property(part, part, part, (name, user, host) => {
        const email = `${user}@${host}`;
        if (identityProblem(name, email) !== null) return;
        expect(`${name}${email}`).not.toMatch(/[<>\n\r\0]/);
        expect(email).toMatch(/^[^-\s][^\s]*@[^\s]+$/);
      }),
    );
  });
});
