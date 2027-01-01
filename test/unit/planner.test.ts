import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import { refArgument, splitRemoteBranch } from '../../src/core/operations/planning';
import type { InProgressKind } from '../../src/shared/types';
import { commit, context, local, OID, remote, repoState, tag } from '../helpers/state';

function accepted(request: PlannableRequest, ctx: PlanContext = context()) {
  const planned = planOperation(request, ctx);
  if (!planned.ok) throw new Error(`Refused: ${planned.problem}`);
  return planned.operation;
}
const commands = (request: PlannableRequest, ctx?: PlanContext) =>
  accepted(request, ctx).plan.steps.map((step) => step.command);
function refused(request: PlannableRequest, ctx: PlanContext = context()) {
  const planned = planOperation(request, ctx);
  if (planned.ok) throw new Error(`Accepted: ${planned.operation.plan.steps.map((s) => s.command).join('; ')}`);
  return planned;
}

const list = (...subjects: string[]) => ({
  items: subjects.map((subject) => commit({ subject })),
  total: subjects.length,
});
const target = (overrides: object = {}) => ({ ...commit(), inHead: false, containsHead: false, ...overrides });
const headCommit = (overrides: object = {}) => ({ ...commit(), published: false, ...overrides });
const head = (overrides: object) => ({ head: { ...repoState().head, ...overrides } });
const edited = [{ path: 'a.txt', kind: 'modified' as const }];

describe('files', () => {
  const state = {
    staged: [
      { path: 'new.txt', origPath: 'old.txt', kind: 'renamed' as const },
      { path: 's.txt', kind: 'added' as const },
    ],
    unstaged: [...edited, { path: 'n.txt', kind: 'untracked' as const }],
    conflicted: [{ path: 'c.txt', kind: 'conflicted' as const }],
  };

  it('stages known files only, without a preview', () => {
    const { plan, restorePoint } = accepted({ type: 'stage', paths: ['a.txt', 'c.txt', 'gone.txt'] }, context(state));
    expect(plan.steps[0]!.command).toBe('git add --all -- a.txt c.txt');
    expect(plan.risk).toBe('routine');
    expect(restorePoint).toBe(false);
  });

  it('asks before staging files that still have conflict markers', () => {
    const { plan } = accepted({ type: 'stage', paths: ['c.txt'] }, context(state, { markers: ['c.txt'] }));
    expect(plan).toMatchObject({ risk: 'caution', confirmLabel: 'Stage anyway', files: { paths: ['c.txt'] } });
  });

  it('unstages both halves of a rename', () => {
    expect(commands({ type: 'unstage', paths: ['new.txt'] }, context(state))).toEqual([
      'git restore --staged -- old.txt new.txt',
    ]);
  });

  it('unstages before the first commit, when there’s nothing to restore from', () => {
    const ctx = context({ ...state, ...head({ oid: null }) });
    expect(commands({ type: 'unstage', paths: ['s.txt'] }, ctx)).toEqual(['git rm --cached --quiet -- s.txt']);
  });

  it('discards edits and deletes new files in separate steps', () => {
    const { plan } = accepted({ type: 'discard', paths: ['a.txt', 'n.txt'] }, context(state));
    expect(plan.steps.map((s) => s.command)).toEqual(['git restore -- a.txt', 'git clean --force -- n.txt']);
    expect(plan).toMatchObject({ risk: 'danger', undo: { available: true } });
  });

  it('keeps a list of the new files, because older versions of Git skip some', () => {
    const planned = planOperation({ type: 'discard', paths: ['a.txt', 'n.txt'] }, context(state));
    expect(planned).toMatchObject({ ok: true, operation: { deletes: ['n.txt'] } });
  });

  it('says what discarding does to edits and to new files', () => {
    const summary = (...paths: string[]) => accepted({ type: 'discard', paths }, context(state)).plan.summary;
    expect(summary('a.txt')).toBe('Removes your unstaged edits from these files.');
    expect(summary('n.txt')).toBe('Deletes these new files.');
    expect(summary('a.txt', 'n.txt')).toContain('deletes the files that are new');
  });

  it('is honest about files undo can’t bring back', () => {
    const { plan } = accepted({ type: 'discard', paths: ['n.txt'] }, context(state, { unrecoverable: ['n.txt'] }));
    expect(plan.warnings[0]).toContain('n.txt');
    expect(plan.undo.note).toContain('except');
  });

  it('won’t delete a nested repository', () => {
    const ctx = context({ unstaged: [{ path: 'vendor/', kind: 'untracked' }] });
    expect(refused({ type: 'discard', paths: ['vendor/'] }, ctx).problem).toContain('another Git repository');
  });

  it.each(['stage', 'unstage', 'discard'] as const)('refuses to %s nothing', (type) => {
    refused({ type, paths: ['unknown'] });
  });

  it('splits long file lists so the command fits on Windows', () => {
    const paths = Array.from({ length: 1000 }, (_, i) => `${'folder/'.repeat(10)}${i}.txt`);
    const ctx = context({ unstaged: paths.map((path) => ({ path, kind: 'modified' })) });
    const { steps } = accepted({ type: 'stage', paths }, ctx).plan;
    expect(steps.length).toBeGreaterThan(1);
    for (const { args } of steps) expect(args.join(' ').length).toBeLessThan(30_000);
    expect(steps.flatMap(({ args }) => args.slice(3))).toEqual(paths);
  });
});

describe('commit', () => {
  const base = { type: 'commit', message: 'Fix it', amend: false, all: false } as const;

  it('commits what’s staged', () => {
    const { plan, label } = accepted({ ...base, message: '  Fix "it"  ' }, context({ staged: edited }));
    expect(plan.steps.map((s) => s.command)).toEqual([`git commit --message 'Fix "it"'`]);
    expect(plan.risk).toBe('routine');
    expect(label).toBe('Commit “Fix "it"”');
  });

  it('can stage everything first', () => {
    expect(commands({ ...base, all: true }, context({ unstaged: edited }))).toEqual([
      'git add --all',
      `git commit --message 'Fix it'`,
    ]);
  });

  it('needs a message', () => {
    expect(refused({ ...base, message: ' \n' }, context({ staged: edited })).problem).toContain('message');
  });

  it('tells apart nothing staged and nothing changed', () => {
    expect(refused(base, context({ unstaged: edited })).problem).toBe('Nothing is staged.');
    expect(refused(base).problem).toBe('There’s nothing to commit.');
  });

  it('refuses while files have conflicts', () => {
    const ctx = context({ conflicted: [{ path: 'c', kind: 'conflicted' }], inProgress: 'merge' });
    expect(refused(base, ctx).problem).toContain('conflicts');
  });

  it('finishes a merge even when nothing differs', () => {
    expect(commands(base, context({ inProgress: 'merge' }))).toHaveLength(1);
  });

  it('amends, keeping the message when none is given', () => {
    const { plan } = accepted({ ...base, message: '', amend: true }, context({}, { headCommit: headCommit() }));
    expect(plan.steps[0]!.command).toBe('git commit --amend --no-edit');
    expect(plan).toMatchObject({ risk: 'caution', warnings: [] });
  });

  it('warns about amending something others may have', () => {
    const ctx = context({}, { headCommit: headCommit({ published: true }) });
    expect(accepted({ ...base, amend: true }, ctx).plan.warnings[0]).toContain('already on a remote');
  });

  it('can’t amend before the first commit', () => {
    refused({ ...base, amend: true }, context(head({ oid: null })));
  });

  it('shortens long subjects in the undo history', () => {
    const { label } = accepted({ ...base, message: 'x'.repeat(200) }, context({ staged: edited }));
    expect(label.length).toBeLessThan(65);
  });
});

describe('taking back and reverting commits', () => {
  it('takes back the last commit and keeps its changes', () => {
    const { plan } = accepted({ type: 'uncommit' }, context({}, { headCommit: headCommit() }));
    expect(plan.steps[0]!.command).toBe(`git reset --soft 'HEAD~1'`);
    expect(plan.risk).toBe('caution');
  });

  it.each([
    ['no commits', null, 'no commit'],
    ['the first commit', headCommit({ parents: [] }), 'first commit'],
    ['a merge', headCommit({ parents: ['x', 'y'] }), 'is a merge'],
  ])('refuses for %s', (_name, commitAtHead, reason) => {
    expect(refused({ type: 'uncommit' }, context({}, { headCommit: commitAtHead })).problem).toContain(reason);
  });

  it('reverts a commit, and a merge relative to its first parent', () => {
    const request = { type: 'revert', commit: OID('a') } as const;
    expect(commands(request, context({}, { target: target({ inHead: true }) }))).toEqual([
      `git revert --no-edit ${OID('a')}`,
    ]);
    const merge = context({}, { target: target({ inHead: true, parents: ['x', 'y'] }) });
    expect(commands(request, merge)).toEqual([`git revert --no-edit --mainline 1 ${OID('a')}`]);
  });

  it('only reverts commits of this branch, by full ID', () => {
    expect(refused({ type: 'revert', commit: OID('a') }, context({}, { target: target() })).problem).toContain('current branch');
    refused({ type: 'revert', commit: '--abort' }, context({}, { target: target({ inHead: true }) }));
  });
});

describe('branches', () => {
  it('creates a branch here or from another point', () => {
    const ctx = context({}, { target: target() });
    expect(commands({ type: 'createBranch', name: 'x', checkout: true }, ctx)).toEqual(['git switch --create x']);
    expect(commands({ type: 'createBranch', name: 'x', checkout: false, startPoint: 'feature' }, ctx)).toEqual([
      'git branch x feature',
    ]);
  });

  it('doesn’t link a new branch to the remote branch it starts from', () => {
    const ctx = context({}, { target: target() });
    expect(commands({ type: 'createBranch', name: 'x', checkout: true, startPoint: 'origin/main' }, ctx)).toEqual([
      'git switch --no-track --create x origin/main',
    ]);
  });

  it.each([
    ['a bad name', 'a b', {}, 'spaces'],
    ['an existing name', 'feature', {}, 'already exists'],
    ['no commits yet', 'x', head({ oid: null }), 'first commit'],
  ])('refuses to create one with %s', (_name, name, state, reason) => {
    expect(refused({ type: 'createBranch', name, checkout: true }, context(state)).problem).toContain(reason);
  });

  it('refuses an unknown starting point', () => {
    refused({ type: 'createBranch', name: 'x', checkout: true, startPoint: 'nope' });
  });

  it('switches, and mentions changes that come along', () => {
    const { plan } = accepted({ type: 'switchBranch', branch: 'feature' }, context({ unstaged: edited }));
    expect(plan.steps[0]!.command).toBe('git switch feature');
    expect(plan.summary).toContain('come along');
  });

  it('warns about commits that no branch holds', () => {
    const { plan } = accepted({ type: 'switchBranch', branch: 'feature' }, context({}, { orphans: list('Lost') }));
    expect(plan).toMatchObject({ risk: 'caution', commits: { total: 1 } });
  });

  it('won’t switch to the same or a missing branch', () => {
    refused({ type: 'switchBranch', branch: 'main' });
    refused({ type: 'switchBranch', branch: 'nope' });
  });

  it('works on a remote branch through a linked local one', () => {
    const ctx = context({ refs: [local('main'), remote('origin/topic/x')] });
    expect(commands({ type: 'trackBranch', remoteBranch: 'origin/topic/x' }, ctx)).toEqual([
      'git switch --create topic/x --track origin/topic/x',
    ]);
  });

  it('refuses when the local branch exists, or the remote doesn’t', () => {
    expect(refused({ type: 'trackBranch', remoteBranch: 'origin/main' }).suggestion).toContain('local “main”');
    refused({ type: 'trackBranch', remoteBranch: 'origin/nope' });
    refused({ type: 'trackBranch', remoteBranch: 'origin/main' }, context({ remotes: [] }));
  });

  it('explains what it means to have no branch', () => {
    const { plan } = accepted({ type: 'checkoutCommit', commit: OID('a') }, context({}, { target: target() }));
    expect(plan.steps[0]!.command).toBe(`git switch --detach ${OID('a')}`);
    expect(plan).toMatchObject({ risk: 'caution' });
    expect(plan.summary).toContain('detached HEAD');
    refused({ type: 'checkoutCommit', commit: 'main' }, context({}, { target: target() }));
  });

  it('renames, and says the remote keeps its name', () => {
    const { plan } = accepted({ type: 'renameBranch', from: 'main', to: 'trunk' });
    expect(plan.steps[0]!.command).toBe('git branch --move main trunk');
    expect(plan.warnings[0]).toContain('origin/main');
    for (const to of ['main', 'feature', 'MAIN', 'a b']) refused({ type: 'renameBranch', from: 'main', to });
    refused({ type: 'renameBranch', from: 'nope', to: 'x' });
  });

  it('treats deleting a merged branch as safe, and an unmerged one as dangerous', () => {
    const request = { type: 'deleteBranch', branch: 'feature', force: false } as const;
    expect(accepted(request).plan).toMatchObject({ risk: 'safe', undo: { available: true } });
    const { plan } = accepted(request, context({}, { orphans: list('One', 'Two') }));
    expect(plan).toMatchObject({ risk: 'danger', commits: { total: 2 } });
    expect(plan.summary).toContain('2 commits');
  });

  it('won’t delete the current or a missing branch', () => {
    refused({ type: 'deleteBranch', branch: 'main', force: false });
    refused({ type: 'deleteBranch', branch: 'nope', force: false });
  });
});

describe('merge', () => {
  const request = { type: 'merge', source: 'feature', strategy: 'auto' } as const;
  const diverged = { target: target(), incoming: list('A', 'B') };

  it('says when no merge commit is needed', () => {
    const { plan } = accepted(request, context({}, { ...diverged, target: target({ containsHead: true }) }));
    expect(plan.summary).toContain('No merge commit');
    expect(plan.steps[0]!.command).toBe('git merge feature');
  });

  it.each([
    ['auto', 'git merge --no-edit feature'],
    ['no-ff', 'git merge --no-ff --no-edit feature'],
    ['squash', 'git merge --squash feature'],
  ] as const)('uses the %s strategy', (strategy, command) => {
    expect(commands({ ...request, strategy }, context({}, diverged))).toEqual([command]);
  });

  it('names the files likely to conflict', () => {
    const { plan } = accepted(request, context({}, { ...diverged, predictedConflicts: ['a.txt'] }));
    expect(plan).toMatchObject({ risk: 'caution', files: { heading: 'Likely conflicts', paths: ['a.txt'] } });
  });

  it('refuses when there’s nothing to do or it can’t work', () => {
    expect(refused(request, context({}, { target: target({ inHead: true }) })).problem).toContain('already has everything');
    expect(refused({ ...request, source: 'main' }, context({}, diverged)).problem).toContain('itself');
    expect(refused({ ...request, strategy: 'ff-only' }, context({}, diverged)).problem).toContain('fast-forward');
    refused({ ...request, source: 'nope' });
    refused(request, context(head({ oid: null }), diverged));
  });
});

describe('fetch and pull', () => {
  it('fetches every remote, and can forget deleted branches', () => {
    expect(commands({ type: 'fetch', prune: false })).toEqual(['git fetch --all']);
    expect(commands({ type: 'fetch', prune: true })).toEqual(['git fetch --all --prune']);
    refused({ type: 'fetch', prune: false }, context({ remotes: [] }));
  });

  it.each([
    ['merge', 'git pull --no-rebase --no-edit'],
    ['rebase', 'git pull --rebase'],
    ['ff-only', 'git pull --ff-only'],
  ] as const)('pulls with %s', (strategy, command) => {
    expect(commands({ type: 'pull', strategy }, context({}, { target: target() }))).toEqual([command]);
  });

  it('mentions that a rebase changes commit IDs', () => {
    const { plan } = accepted({ type: 'pull', strategy: 'rebase' }, context({}, { target: target(), outgoing: list('Mine') }));
    expect(plan.warnings[0]).toContain('new IDs');
  });

  it('explains why it can’t pull', () => {
    const pull = { type: 'pull', strategy: 'merge' } as const;
    expect(refused(pull, context(head({ branch: null }))).problem).toContain('not on a branch');
    expect(refused(pull, context(head({ upstream: null }))).suggestion).toContain('Push it once');
    expect(refused(pull).problem).toContain('no longer exists');
  });
});

describe('push', () => {
  const push = { type: 'push', force: false } as const;
  const force = { type: 'push', force: true } as const;
  const linked = { target: target() };

  it('pushes to the linked branch', () => {
    const { plan, restorePoint } = accepted(push, context({}, { ...linked, outgoing: list('A') }));
    expect(plan.steps[0]!.command).toBe('git push origin main');
    expect(plan).toMatchObject({ risk: 'safe', undo: { available: false } });
    expect(restorePoint).toBe(false);
  });

  it('publishes a branch that isn’t linked yet', () => {
    const ctx = context({ ...head({ upstream: null }), remotes: ['backup', 'origin'] }, { outgoing: list('A') });
    expect(commands(push, ctx)).toEqual(['git push --set-upstream origin main']);
    expect(commands({ ...push, remote: 'backup' }, ctx)).toEqual(['git push --set-upstream backup main']);
    refused({ ...push, remote: '--evil' }, ctx);
  });

  it('publishes again when the remote branch was deleted', () => {
    const ctx = context({ ...head({ upstream: 'fork/main', upstreamGone: true }), remotes: ['origin', 'fork'] });
    expect(commands(push, ctx)).toEqual(['git push --set-upstream fork main']);
  });

  it('asks to pull first when the remote has more', () => {
    expect(refused(push, context({}, { ...linked, incoming: list('Theirs'), outgoing: list('Mine') })).suggestion).toContain('Pull first');
    expect(refused(push, context({}, { ...linked, incoming: list('Theirs') })).problem).toContain('nothing to push');
  });

  it('doesn’t send anyone to a pull that brings back what they changed', () => {
    const facts = { ...linked, incoming: list('Old'), outgoing: list('New') };
    expect(refused(push, context(head({ ahead: 1, behind: 1, replaced: 1 }), facts))).toEqual(
      expect.objectContaining({ problem: expect.stringContaining('1 commit that this branch had before'), suggestion: expect.stringContaining('Force push') }),
    );
    expect(refused(push, context(head({ ahead: 1, behind: 2, replaced: 1 }), facts)).suggestion).toContain('Pull first');
    const pull = (behind: number, replaced: number) => accepted({ type: 'pull', strategy: 'merge' }, context(head({ ahead: 1, behind, replaced }), facts)).plan;
    expect(pull(1, 1)).toMatchObject({ risk: 'caution', warnings: [expect.stringContaining('Pulling brings it back. To replace it on the remote, force push')] });
    expect(pull(2, 2).warnings[0]).toContain('Pulling brings them back. To replace them');
    expect(pull(3, 2).warnings).toEqual(['This branch had 2 of the 3 new commits before you changed its history. Pulling brings them back.']);
    expect(pull(3, 0)).toMatchObject({ risk: 'safe', warnings: [] });
  });

  it('force pushes only over the exact commit that was shown', () => {
    const { plan } = accepted(force, context({}, { ...linked, incoming: list('Theirs'), outgoing: list('Mine') }));
    expect(plan.steps[0]!.command).toBe(`git push --force-with-lease=main:${OID('a')} origin main`);
    expect(plan).toMatchObject({ risk: 'danger', commits: { heading: 'Commits removed from the remote' } });
  });

  it('doesn’t force when it isn’t needed', () => {
    expect(commands(force, context({}, { ...linked, outgoing: list('A') }))).toEqual(['git push origin main']);
  });

  it('points out when the branch names differ', () => {
    const state = { ...head({ branch: 'feature', upstream: 'origin/main' }) };
    const { plan } = accepted(push, context(state, { ...linked, outgoing: list('A') }));
    expect(plan.steps[0]!.command).toBe('git push origin feature:refs/heads/main');
    expect(plan.risk).toBe('caution');
  });

  it.each([
    ['nothing new', {}, linked],
    ['no commits', head({ oid: null }), {}],
    ['no branch', head({ branch: null }), {}],
    ['no remote', { remotes: [] }, {}],
  ])('refuses with %s', (_name, state, facts) => {
    refused(push, context(state, facts));
  });
});

describe('when an action stopped halfway', () => {
  it.each([
    ['merge', 'git commit --no-edit', 'git merge --abort'],
    ['rebase', 'git rebase --continue', 'git rebase --abort'],
    ['cherry-pick', 'git cherry-pick --continue', 'git cherry-pick --abort'],
    ['revert', 'git revert --continue', 'git revert --abort'],
  ] as const)('continues or aborts a %s', (inProgress, next, stop) => {
    expect(commands({ type: 'continue' }, context({ inProgress, staged: edited }))).toEqual([next]);
    expect(commands({ type: 'abort' }, context({ inProgress }))).toEqual([stop]);
  });

  it('continues only once conflicts are resolved', () => {
    const conflicted = [{ path: 'a', kind: 'conflicted' as const }];
    expect(refused({ type: 'continue' }, context({ inProgress: 'merge', conflicted })).problem).toBe('1 file still has conflicts.');
  });

  it('has nothing to continue or abort otherwise', () => {
    refused({ type: 'continue' });
    refused({ type: 'abort' });
  });

  const blocked: PlannableRequest[] = [
    { type: 'switchBranch', branch: 'feature' },
    { type: 'merge', source: 'feature', strategy: 'auto' },
    { type: 'pull', strategy: 'merge' },
    { type: 'push', force: false },
    { type: 'uncommit' },
    { type: 'createBranch', name: 'x', checkout: true },
    { type: 'commit', message: 'x', amend: true, all: false },
  ];
  it.each(blocked)('blocks $type until it’s finished', (request) => {
    expect(refused(request, context({ inProgress: 'merge' })).problem).toBe('A merge is in progress.');
  });

  it('commits during a merge, but not during a rebase', () => {
    const request = { type: 'commit', message: 'x', amend: false, all: false } as const;
    accepted(request, context({ inProgress: 'merge' as InProgressKind }));
    refused(request, context({ inProgress: 'rebase', staged: edited }));
  });
});

describe('details every plan shares', () => {
  it('gets a new fingerprint when the plan or HEAD changes', () => {
    const request = { type: 'createBranch', name: 'x', checkout: true } as const;
    const print = (ctx: PlanContext) => accepted(request, ctx).plan.fingerprint;
    expect(print(context())).toBe(print(context()));
    expect(print(context())).not.toBe(print(context(head({ oid: OID('c') }))));
    expect(print(context())).not.toBe(accepted({ ...request, name: 'y' }).plan.fingerprint);
  });

  it('uses the full name when a tag has the same name as a branch, or when it starts with a dash', () => {
    const state = repoState({ refs: [local('v1'), tag('v1'), local('main'), local('--exec=id')] });
    expect(refArgument(state, local('v1'))).toBe('refs/heads/v1');
    expect(refArgument(state, local('--exec=id'))).toBe('refs/heads/--exec=id');
    expect(refArgument(state, local('main'))).toBe('main');
  });

  it('splits remote branches even when a remote has a slash in its name', () => {
    const state = repoState({ remotes: ['team', 'team/fork'] });
    expect(splitRemoteBranch(state, 'team/fork/x/y')).toEqual({ remote: 'team/fork', branch: 'x/y' });
    expect(splitRemoteBranch(state, 'other/x')).toBeNull();
  });
});

describe('where a new branch starts', () => {
  const refs = [local('main'), local('feature'), remote('origin/main'), tag('v1')];
  const elsewhere = { refs };
  const create = (startPoint: string, checkout = true) => ({ type: 'createBranch', name: 'x', startPoint, checkout }) as const;
  const plans = (startPoint: string, state: Parameters<typeof context>[0] = elsewhere, checkout = true) =>
    accepted(create(startPoint, checkout), context(state, { target: target() })).plan;

  it.each([
    ['feature', 'feature'],
    ['refs/heads/feature', 'feature'],
    ['v1', 'v1'],
    ['refs/tags/v1', 'v1'],
    [OID('c'), OID('c')],
  ])('uses the name a person would type for %s', (startPoint, name) => {
    expect(plans(startPoint).steps.map((step) => step.command)).toEqual([`git switch --create x ${name}`]);
    expect(plans(startPoint, elsewhere, false).steps.map((step) => step.command)).toEqual([`git branch x ${name}`]);
  });

  it.each(['origin/main', 'refs/remotes/origin/main'])('never links the new branch to a remote one, given %s', (startPoint) => {
    expect(plans(startPoint).steps[0]!.command).toBe('git switch --no-track --create x origin/main');
    expect(plans(startPoint, elsewhere, false).steps[0]!.command).toBe('git branch --no-track x origin/main');
  });

  it('uses full names when a short one could mean something else', () => {
    const state = { refs: [...refs, tag('feature'), local('origin/main')] };
    expect(plans('refs/heads/feature', state).steps[0]!.command).toBe('git switch --create x refs/heads/feature');
    expect(plans('refs/tags/feature', state).steps[0]!.command).toBe('git switch --create x refs/tags/feature');
    expect(plans('refs/remotes/origin/main', state).steps[0]!.command).toBe('git switch --no-track --create x refs/remotes/origin/main');
    expect(plans('refs/heads/origin/main', state).steps[0]!.command).toBe('git switch --create x refs/heads/origin/main');
    expect(plans('refs/heads/feature', state).summary).toContain('from refs/heads/feature ');
    // A short name means the branch.
    expect(plans('feature', state).steps[0]!.command).toBe('git switch --create x refs/heads/feature');
  });

  it.each([
    ...['HEAD', 'ORIG_HEAD', 'fetch_head', '@', 'stash', 'heads/x', 'Tags/x', 'remotes/origin/x', 'worktree/gitplex/1', 'prefetch/x', 'BISECT_EXPECTED_REV'],
    ...['a'.repeat(40), 'A'.repeat(64), '-x', '+x', 'origin', 'ORIGIN', 'Feature'],
  ])('uses the full name for a tag named %s, which Git could take for something else', (name) => {
    const state = { refs: [...refs, tag(name)], remotes: ['origin'] };
    expect(plans(`refs/tags/${name}`, state).steps[0]!.args.at(-1)).toBe(`refs/tags/${name}`);
  });

  it.each(['abc1234', 'a'.repeat(39), 'header', 'headless', 'stash2', 'my/heads/x', 'v1.0', 'x+y', 'originals'])('keeps the short name for a tag named %s', (name) => {
    expect(plans(`refs/tags/${name}`, { refs: [...refs, tag(name)], remotes: ['origin'] }).steps[0]!.args.at(-1)).toBe(name);
  });

  it.each(['remotes/origin/main', 'worktree/gitplex/1', 'HEAD~1', ':/text', 'abc1234'])('refuses %s, which is no branch, tag or complete ID', (startPoint) => {
    expect(refused(create(startPoint), context(elsewhere, { target: target() })).problem).toBe('The starting point wasn’t found.');
  });

  it.each(['refs/heads/gone', 'refs/remotes/origin/gone', 'refs/tags/gone'])('refuses %s once it’s gone, even if Git would find something', (startPoint) => {
    expect(refused(create(startPoint), context(elsewhere, { target: target() })).problem).toBe('The starting point wasn’t found.');
  });

  it('says where the branch starts when that isn’t what’s checked out', () => {
    expect(plans('refs/remotes/origin/main').summary).toBe(
      'Creates “x” from origin/main and switches to it. New commits go there and leave other branches alone.',
    );
    expect(plans('refs/tags/v1', elsewhere, false).summary).toBe('Creates “x” from v1 and stays where you are.');
    expect(plans(OID('c'), elsewhere, false).summary).toBe('Creates “x” from ccccccc and stays where you are.');
    for (const current of ['main', 'refs/heads/main']) expect(plans(current, elsewhere, false).summary).toBe('Creates “x” and stays where you are.');
    const detached = { ...elsewhere, ...head({ branch: null }) };
    expect(plans(OID('a'), detached, false).summary).toBe('Creates “x” and stays where you are.');
  });

  it('warns about commits that no branch holds when it leaves them behind', () => {
    const ctx = context(head({ branch: null }), { target: target(), orphans: list('Lost') });
    expect(accepted(create(OID('c')), ctx).plan).toMatchObject({ risk: 'caution', commits: { total: 1 } });
  });
});
