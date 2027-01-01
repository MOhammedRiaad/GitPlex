import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { describeStash } from '../../src/core/operations/planStash';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import { firstRewritten } from '../../src/core/operations/rebaseRange';
import type { ConflictKind, RebaseAction, RebaseItem, RepoState } from '../../src/shared/types';
import { commit, context, local, OID, repoState } from '../helpers/state';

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
const commands = (request: PlannableRequest, ctx: PlanContext) => accepted(request, ctx).plan.steps.map((s) => s.command);
const noCommits = { head: { ...repoState().head, oid: null } };
const edited = { path: 'a.txt', kind: 'modified' as const };
const created = { path: 'n.txt', kind: 'untracked' as const };
const conflict = (path: string, kind: ConflictKind = 'both-changed') => ({ path, kind: 'conflicted' as const, conflict: kind });

describe('stashing', () => {
  const stash = { type: 'stash', message: ' Half done ', untracked: true } as const;

  it('names the stash and says which files it takes', () => {
    const { plan, label } = accepted(stash, context({ staged: [edited], unstaged: [edited, created] }));
    expect(plan.steps[0]!.command).toBe("git stash push --include-untracked --message 'Half done'");
    expect(plan).toMatchObject({ risk: 'safe', files: { paths: ['a.txt', 'n.txt'] }, undo: { available: true } });
    expect(label).toBe('Stash “Half done”');
  });

  it('leaves new files out when asked to, and says so', () => {
    const { plan, label } = accepted({ ...stash, message: '', untracked: false }, context({ unstaged: [edited, created] }));
    expect(plan.steps[0]!.command).toBe('git stash push');
    expect(plan.files!.paths).toEqual(['a.txt']);
    expect(plan.warnings).toEqual(['1 file Git isn’t tracking yet will stay where they are.']);
    expect(label).toBe('Stash 1 file');
  });

  it('doesn’t promise undo for files that are too large', () => {
    const ctx = context({ unstaged: [created] }, { unrecoverable: ['n.txt'] });
    expect(accepted(stash, ctx).plan.undo).toMatchObject({ available: false, note: expect.stringContaining('n.txt') });
  });

  it.each([
    ['no commits', { ...noCommits, staged: [edited] }, /first commit/],
    ['no changes', {}, /no changes/],
    ['conflicts', { conflicted: [conflict('c')] }, /conflicts/],
    ['only a nested repository', { unstaged: [{ path: 'nested/', kind: 'untracked' as const }] }, /no changes/],
    ['something in progress', { inProgress: 'merge' as const, staged: [edited] }, /in progress/],
  ])('refuses with %s', (_, state, reason) => {
    expect(refused(stash, context(state))).toMatch(reason);
  });

  it('points out that new files can be included', () => {
    expect(refused({ ...stash, untracked: false }, context({ unstaged: [created] }))).toMatch(/Include new files/);
  });
});

describe('a stash', () => {
  const stashes = [
    { oid: OID('1'), name: 'Top', branch: 'main', date: 1 },
    { oid: OID('2'), name: null, branch: 'login', date: 1 },
  ];
  const ctx = (facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) =>
    context({ stashes, ...state }, { stashFiles: ['a.txt'], ...facts });

  it('is found by its ID, whatever its position', () => {
    expect(commands({ type: 'applyStash', stash: OID('2'), keep: false }, ctx())).toEqual(["git stash pop 'stash@{1}'"]);
    expect(commands({ type: 'applyStash', stash: OID('1'), keep: true }, ctx())).toEqual(["git stash apply 'stash@{0}'"]);
    expect(accepted({ type: 'dropStash', stash: OID('2') }, ctx()).plan).toMatchObject({
      risk: 'danger',
      summary: 'Deletes “Changes from login” and the changes in it.',
      files: { paths: ['a.txt'] },
    });
  });

  it('warns about conflicts and says the stash stays', () => {
    const { plan } = accepted(
      { type: 'applyStash', stash: OID('1'), keep: false },
      ctx({ pick: { conflicts: ['a.txt'], changesNothing: false } }),
    );
    expect(plan.risk).toBe('caution');
    expect(plan.warnings.join(' ')).toMatch(/Expect conflicts.*stays in the list/);
  });

  it('is refused when it’s gone, or while files have conflicts', () => {
    expect(refused({ type: 'applyStash', stash: OID('9'), keep: false }, ctx())).toMatch(/no longer exists/);
    expect(refused({ type: 'dropStash', stash: OID('9') }, ctx())).toMatch(/no longer exists/);
    expect(refused({ type: 'applyStash', stash: OID('1'), keep: false }, ctx({}, { conflicted: [conflict('c')] }))).toMatch(
      /conflicts/,
    );
  });

  it('has a name even when nobody gave it one', () => {
    expect(describeStash({ name: null, branch: null })).toBe('Unnamed changes');
  });
});

describe('copying a commit', () => {
  const pick = { type: 'cherryPick', commit: OID('c') } as const;
  const target = (overrides: object = {}) => ({ ...commit({ oid: OID('c') }), inHead: false, containsHead: false, ...overrides });

  it('copies commits and merges', () => {
    expect(commands(pick, context({}, { target: target() }))).toEqual([`git cherry-pick ${OID('c')}`]);
    const merge = target({ parents: [OID('1'), OID('2')] });
    expect(commands(pick, context({}, { target: merge }))).toEqual([`git cherry-pick --mainline 1 ${OID('c')}`]);
  });

  it.each([
    ['is already here', {}, { target: target({ inHead: true }) }, /“main” already has that commit/],
    ['would change nothing', {}, { target: target(), pick: { conflicts: [], changesNothing: true } }, /already has the changes/],
    ['is unknown', {}, {}, /wasn’t found/],
    ['comes before the first one', noCommits, { target: target() }, /first commit/],
  ])('refuses when it %s', (_, state, facts, reason) => {
    expect(refused(pick, context(state, facts))).toMatch(reason);
  });
});

describe('editing commits', () => {
  const range = ['1', '2', '3'].map((digit) => commit({ oid: OID(digit), subject: `Commit ${digit}`, parents: [OID('0')] }));
  const item = (digit: string, action: RebaseAction = 'pick', message?: string): RebaseItem => ({
    commit: OID(digit),
    action,
    ...(message === undefined ? {} : { message }),
  });
  const rebase = (...items: RebaseItem[]): PlannableRequest => ({ type: 'rebase', base: OID('0'), items });
  const ctx = (facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) => context(state, { range, ...facts });

  it('writes the instructions Git needs, and shows them readably', () => {
    const { plan, script } = accepted(rebase(item('2', 'reword', 'New'), item('1'), item('3', 'fixup')), ctx());
    expect(plan.steps[0]!.command).toBe(`git rebase --interactive --empty=drop ${OID('0')}`);
    expect(plan.todo).toEqual(['reword 2222222 Commit 2', 'pick 1111111 Commit 1', 'fixup 3333333 Commit 3']);
    expect(script).toEqual({
      todo: [`reword ${OID('2')}`, `pick ${OID('1')}`, `fixup ${OID('3')}`],
      messages: { [OID('2')]: 'New' },
    });
    expect(plan.summary).toContain('gives 1 commit a new message, combines 1 commit with an older one and changes the order');
  });

  it('doesn’t call it a new order when a commit is only removed', () => {
    const { plan } = accepted(rebase(item('1'), item('2', 'drop'), item('3')), ctx());
    expect(plan.summary).toContain('Rewrites your latest commits: removes 1 commit.');
    expect(plan.commits).toMatchObject({ total: 1, items: [{ subject: 'Commit 2' }] });
  });

  it('leaves out older commits that stay as they are', () => {
    const { plan, script, label } = accepted(rebase(item('1'), item('3'), item('2')), ctx());
    expect(plan.steps[0]!.command).toBe(`git rebase --interactive --empty=drop ${OID('1')}`);
    expect(plan.todo).toEqual(['pick 3333333 Commit 3', 'pick 2222222 Commit 2']);
    expect(script!.todo).toEqual([`pick ${OID('3')}`, `pick ${OID('2')}`]);
    expect(label).toBe('Edit 2 commits');
    // The one it’s combined with changes too.
    expect(accepted(rebase(item('1'), item('2'), item('3', 'fixup')), ctx()).plan.todo).toEqual(['pick 2222222 Commit 2', 'fixup 3333333 Commit 3']);
  });

  it('leaves a commit alone that gets the message it has', () => {
    const facts = ctx({ sameMessages: new Set([OID('1'), OID('2')]) });
    expect(refused(rebase(item('1', 'reword', 'Commit 1'), item('2'), item('3')), facts)).toContain('Nothing to change yet.');
    const { plan, script } = accepted(rebase(item('1'), item('3', 'reword', 'New'), item('2', 'reword', 'Commit 2')), facts);
    expect(plan.todo).toEqual(['reword 3333333 Commit 3', 'pick 2222222 Commit 2']);
    expect(script!.messages).toEqual({ [OID('3')]: 'New' });
  });

  it('keeps one commit before the removed ones, because Git stops when nothing else is left', () => {
    const { plan, label } = accepted(rebase(item('1'), item('2', 'drop'), item('3', 'drop')), ctx());
    expect(plan.steps[0]!.command).toBe(`git rebase --interactive --empty=drop ${OID('0')}`);
    expect(plan.todo).toEqual(['pick 1111111 Commit 1', 'drop 2222222 Commit 2', 'drop 3333333 Commit 3']);
    expect(label).toBe('Edit 2 commits');
    expect(accepted(rebase(item('1'), item('2'), item('3', 'drop')), ctx()).plan.todo).toEqual(['pick 2222222 Commit 2', 'drop 3333333 Commit 3']);
  });

  it('starts from the root, and works with older versions of Git', () => {
    const request = { ...rebase(item('2'), item('1'), item('3')), base: null } as PlannableRequest;
    expect(commands(request, ctx({ gitVersion: [2, 25, 0] }))).toEqual(['git rebase --interactive --root']);
  });

  it('warns about shared commits and branches that stay behind', () => {
    const refs = [local('main', { oid: OID('3') }), local('old', { oid: OID('2') })];
    const { plan } = accepted(rebase(item('2'), item('1'), item('3')), ctx({ rewritesPublished: true }, { refs }));
    expect(plan.warnings).toEqual([expect.stringContaining('already on a remote'), '“old” keeps the old commits.']);
  });

  it('gives a different fingerprint when only a message differs', () => {
    const print = (message: string) => accepted(rebase(item('1', 'reword', message), item('2'), item('3')), ctx()).plan.fingerprint;
    expect(print('One')).not.toBe(print('Two'));
  });

  it.each([
    ['nothing changed', [item('1'), item('2'), item('3')], {}, {}, /Nothing to change/],
    ['a commit is missing', [item('1'), item('2')], {}, {}, /history changed/],
    ['a commit is there twice', [item('1'), item('1'), item('3')], {}, {}, /history changed/],
    ['a commit is unknown', [item('1'), item('2'), item('9')], {}, {}, /history changed/],
    ['everything is removed', [item('1', 'drop'), item('2', 'drop'), item('3', 'drop')], {}, {}, /at least one/],
    ['the oldest has nothing to combine with', [item('1', 'fixup'), item('2'), item('3')], {}, {}, /“Commit 1” has no older/],
    ['only removed commits are older', [item('1', 'drop'), item('2', 'squash'), item('3')], {}, {}, /“Commit 2” has no older/],
    ['a message is empty', [item('1', 'reword', '  '), item('2'), item('3')], {}, {}, /new message for “Commit 1”/],
    ['there are uncommitted changes', [item('2'), item('1'), item('3')], {}, { unstaged: [edited] }, /Commit or stash/],
    ['there’s a merge', [item('2'), item('1'), item('3')], { range: [range[0]!, range[1]!, { ...range[2]!, parents: [OID('1'), OID('2')] }] }, {}, /merge/],
  ])('refuses when %s', (_, items, facts, state, reason) => {
    expect(refused(rebase(...items), ctx(facts, state))).toMatch(reason);
  });

  it('never loses a commit, whatever the order and choices', async () => {
    const actions = fc.constantFrom<RebaseAction>('pick', 'reword', 'squash', 'fixup', 'drop');
    await fc.assert(
      fc.property(fc.shuffledSubarray(['1', '2', '3'], { minLength: 3 }), fc.array(actions, { minLength: 3, maxLength: 3 }), (order, chosen) => {
        const items = order.map((digit, index) => item(digit, chosen[index]!, chosen[index] === 'reword' ? 'New' : undefined));
        const planned = planOperation(rebase(...items), ctx());
        if (!planned.ok) return;
        const { plan, script } = planned.operation;
        // What Git isn’t told about is what it builds on, in the same order as before.
        const told = script!.todo.map((line) => line.split(' ')[1]!);
        const kept = range.slice(0, range.length - told.length).map(({ oid }) => oid);
        expect([...kept, ...told].sort()).toEqual(range.map(({ oid }) => oid));
        expect(items.slice(0, kept.length)).toEqual(kept.map((oid) => ({ commit: oid, action: 'pick' })));
        expect(plan.steps[0]!.args.at(-1)).toBe(kept.at(-1) ?? OID('0'));
        // Every commit that disappears is listed in the preview.
        expect(plan.commits?.total ?? 0).toBe(chosen.filter((action) => action === 'drop').length);
      }),
    );
  });

  it('finds the oldest commit that changes', () => {
    expect(firstRewritten([item('1'), item('3'), item('2')], range)).toBe(1);
    expect(firstRewritten([item('1'), item('2'), item('3', 'drop')], range)).toBe(2);
    expect(firstRewritten([item('1'), item('2'), item('3')], range)).toBe(-1);
    // The commit that others are combined with changes too, also when one between them goes.
    expect(firstRewritten([item('1'), item('2'), item('3', 'fixup')], range)).toBe(1);
    expect(firstRewritten([item('1'), item('2', 'drop'), item('3', 'squash')], range)).toBe(0);
    expect(firstRewritten([item('1'), item('2', 'drop'), item('3')], range)).toBe(1);
  });
});

describe('resolving conflicts', () => {
  const sides = { ours: 'main', theirs: 'login' };
  const files = [conflict('both.txt'), conflict('gone.txt', 'deleted-here'), conflict('kept.txt', 'deleted-there')];
  const ctx = (state: Partial<RepoState> = {}) =>
    context({ inProgress: 'merge', conflicted: files, sides, ...state }, { markers: ['both.txt'] });
  const resolve = (side: 'ours' | 'theirs', ...paths: string[]) => ({ type: 'resolve', side, paths }) as const;

  it('deletes files that the chosen side doesn’t have', () => {
    expect(commands(resolve('ours', 'both.txt', 'gone.txt', 'kept.txt'), ctx())).toEqual([
      'git checkout --ours -- both.txt kept.txt',
      'git add -- both.txt kept.txt',
      'git rm --quiet --force -- gone.txt',
    ]);
    expect(commands(resolve('theirs', 'kept.txt'), ctx())).toEqual(['git rm --quiet --force -- kept.txt']);
  });

  it('uses the names of the sides', () => {
    expect(accepted(resolve('theirs', 'both.txt'), ctx()).plan.summary).toMatch(/version from login for 1 file/);
    expect(accepted(resolve('theirs', 'kept.txt'), ctx()).plan.summary).toBe('Deletes 1 file, as in login.');
    expect(accepted(resolve('ours', 'both.txt'), ctx({ sides: null })).plan.summary).toMatch(/your version/);
  });

  it('warns only about files someone already edited', () => {
    expect(accepted(resolve('ours', 'both.txt'), ctx()).plan).toMatchObject({ risk: 'safe', warnings: [] });
    const { plan } = accepted(resolve('ours', 'both.txt'), { ...ctx(), markers: [] });
    expect(plan).toMatchObject({ risk: 'caution', warnings: [expect.stringContaining('both.txt')] });
  });

  it('refuses files without conflicts', () => {
    expect(refused(resolve('ours', 'other.txt'), ctx())).toMatch(/no conflicts anymore/);
  });
});

describe('skipping a commit', () => {
  it.each(['rebase', 'cherry-pick', 'revert'] as const)('works in a %s', (inProgress) => {
    const { plan } = accepted({ type: 'skip' }, context({ inProgress, sides: { ours: 'main', theirs: '“Add login”' } }));
    expect(plan.steps[0]!.command).toBe(`git ${inProgress} --skip`);
    expect(plan).toMatchObject({ risk: 'caution', summary: expect.stringContaining('“Add login”') });
  });

  it('is refused in a merge, or with nothing in progress', () => {
    expect(refused({ type: 'skip' }, context({ inProgress: 'merge' }))).toMatch(/can’t skip/);
    expect(refused({ type: 'skip' }, context())).toMatch(/nothing to skip/);
  });
});

describe('bringing back files', () => {
  const recovery = { label: 'Discard changes', tree: OID('7'), files: [edited] };
  const restore = (...paths: string[]) => ({ type: 'restoreFiles', entry: '1', paths }) as const;

  it('takes them from the saved version', () => {
    expect(commands(restore('a.txt', 'unknown.txt'), context({}, { recovery }))).toEqual([
      `git restore --source=${OID('7')} --worktree -- a.txt`,
    ]);
  });

  it('refuses when the entry or the file is gone', () => {
    expect(refused(restore('a.txt'), context())).toMatch(/no longer exists/);
    expect(refused(restore('unknown.txt'), context({}, { recovery }))).toMatch(/no earlier version/);
  });
});

describe('editing commits with uncommitted changes', () => {
  const older = commit({ oid: OID('b'), parents: [], subject: 'Older' });
  const newer = commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newer' });
  const along = { files: ['a.txt'], conflicts: null };
  const swap: PlannableRequest = { type: 'rebase', base: null, items: [{ commit: newer.oid, action: 'pick' }, { commit: older.oid, action: 'pick' }] };
  const stop: PlannableRequest = { ...swap, items: [{ commit: newer.oid, action: 'edit' }, { commit: older.oid, action: 'pick' }] };
  const dirty = (extra: Partial<PlanContext> = {}) => context({ unstaged: [edited] }, { range: [older, newer], ...extra });
  const mixed = 'You have changes that aren’t committed. Commit or stash them first. They’d get mixed up with the commit you stop at.';
  const plain = 'You have changes that aren’t committed. Commit or stash them first.';

  it('puts them aside around the rebase, and says so', () => {
    const { plan, aside } = accepted(swap, dirty({ along }));
    expect(aside).toBe('new');
    expect(plan.steps.map((step) => step.args.slice(0, 2).join(' '))).toEqual(['stash push', 'rebase --interactive', 'stash pop']);
    expect(plan.risk).toBe('caution');
    expect(plan.warnings).toContain('You have uncommitted changes. GitPlex puts them aside first, and brings them back at the end.');
  });

  it('is refused when it stops at a commit, whether or not they could be put aside', () => {
    expect(refused(stop, dirty({ along }))).toBe(mixed);
    expect(refused(stop, dirty())).toBe(mixed);
  });

  it('is refused as before when they can’t be put aside, such as in a submodule', () => {
    expect(refused(swap, dirty())).toBe(plain);
  });

  it.each([
    ['nothing to change', [{ commit: older.oid, action: 'pick' }, { commit: newer.oid, action: 'pick' }], 'Nothing to change yet.'],
    ['nothing kept', [{ commit: older.oid, action: 'drop' }, { commit: newer.oid, action: 'drop' }], 'Keep at least one commit.'],
    ['nothing to combine with', [{ commit: older.oid, action: 'fixup' }, { commit: newer.oid, action: 'pick' }], 'has no older commit'],
    ['no new message', [{ commit: older.oid, action: 'pick' }, { commit: newer.oid, action: 'reword', message: ' ' }], 'Write a new message'],
    ['nothing to change, with a stop', [{ commit: older.oid, action: 'pick' }], 'The history changed'],
  ] as const)('says first that there’s %s', (_name, items, problem) => {
    const request: PlannableRequest = { type: 'rebase', base: null, items: [...items] };
    for (const facts of [dirty({ along }), dirty()]) expect(refused(request, facts)).toContain(problem);
  });
});
