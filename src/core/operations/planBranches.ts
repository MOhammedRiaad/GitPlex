import type { OperationRequest } from '../../shared/types';
import { findRef, type PlanContext } from './context';
import { accept, countCommits, type Planned, refArgument, refuse, splitRemoteBranch, step, UNDO_YES, withPaths } from './planning';
import { openElsewhere } from './planWorktrees';

/** Looking after branches that aren’t checked out. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

export function planDeleteBranches({ branches }: Request<'deleteBranches'>, { state, orphans }: PlanContext): Planned {
  const names = [...new Set(branches)];
  if (names.length === 0) return refuse('Choose the branches to delete.');
  for (const name of names) {
    if (name.startsWith('-')) return refuse(`The branch name “${name}” starts with a dash.`);
    if (!findRef(state, 'local', name)) return refuse(`There’s no branch named “${name}”.`);
    if (state.head.branch === name) return refuse(`You’re on “${name}” right now.`, 'Switch to another branch, then delete it.');
    const other = openElsewhere(state, name);
    if (other) return refuse(`“${name}” is open in the folder “${other.name}”.`, 'Remove that folder first.');
  }
  const losesCommits = orphans.total > 0;
  const count = names.length === 1 ? '1 branch' : `${names.length} branches`;
  const linked = names.filter((name) => {
    const ref = findRef(state, 'local', name)!;
    return ref.upstream && !ref.upstreamGone;
  });
  return accept({
    title: 'Clean up branches',
    summary: losesCommits
      ? `Deletes ${count}, including ${countCommits(orphans.total)} that ${orphans.total === 1 ? 'exists' : 'exist'} nowhere else.`
      : `Deletes ${count}. All of ${names.length === 1 ? 'its' : 'their'} commits are still on another branch or tag.`,
    steps: withPaths(
      ['branch', '--delete', '--force'],
      names,
      losesCommits
        ? 'Deletes the branches even though some aren’t merged.'
        : 'Deletes the branches. The check above already confirmed their commits are safe.',
    ),
    risk: losesCommits ? 'danger' : 'safe',
    warnings: linked.length > 0 ? [`${linked.length === 1 ? 'One of them is' : `${linked.length} of them are`} still on the remote. This only deletes your own copy.`] : [],
    ...(losesCommits ? { commits: { heading: 'Commits only on these branches', ...orphans } } : {}),
    undo: UNDO_YES,
    confirmLabel: `Delete ${count}`,
    label: `Delete ${count}`,
    doneMessage: `Deleted ${count}.`,
    state,
  });
}

/** Moves a branch forward to what’s on the remote. The files on disk belong to another branch, so they stay. */
export function planUpdateBranch({ branch }: Request<'updateBranch'>, { state }: PlanContext): Planned {
  const ref = findRef(state, 'local', branch);
  if (!ref) return refuse(`There’s no branch named “${branch}”.`);
  if (state.head.branch === branch) return refuse('You’re on this branch right now.', 'Pull to get its new commits.');
  const other = openElsewhere(state, branch);
  if (other) return refuse(`“${branch}” is open in the folder “${other.name}”.`, 'Pull there instead.');
  if (!ref.upstream) return refuse(`“${branch}” isn’t linked to a remote branch.`);
  if (ref.upstreamGone) return refuse(`The remote branch “${ref.upstream}” no longer exists.`);
  const source = splitRemoteBranch(state, ref.upstream);
  if (!source) return refuse(`“${branch}” follows “${ref.upstream}”, which isn’t on a remote.`, 'Switch to it, then merge.');
  if (source.remote.startsWith('-')) return refuse(`The remote name “${source.remote}” starts with a dash, so GitPlex won’t fetch from it.`);
  const { ahead = 0, behind = 0 } = ref;
  if (ahead > 0) return refuse(`“${branch}” has ${countCommits(ahead)} of its own.`, 'Switch to it, then pull to combine them.');
  return accept({
    title: 'Update a branch',
    summary: `Gets the new commits on “${ref.upstream}”${behind > 0 ? ` (${behind} at the last fetch)` : ''} and moves “${branch}” forward to them. You stay where you are, and your files don’t change.`,
    steps: [
      step(
        ['fetch', source.remote, `refs/heads/${source.branch}:refs/heads/${branch}`],
        'Downloads new commits, and moves the branch only if it has none of its own.',
      ),
    ],
    risk: 'safe',
    undo: UNDO_YES,
    confirmLabel: 'Update branch',
    label: `Update ${branch}`,
    doneMessage: `${branch} has everything from ${ref.upstream}.`,
    state,
  });
}

/** Chooses which remote branch a branch pulls from and pushes to. */
export function planSetUpstream({ branch, upstream }: Request<'setUpstream'>, { state }: PlanContext): Planned {
  if (branch.startsWith('-')) return refuse(`The branch name “${branch}” starts with a dash.`);
  const ref = findRef(state, 'local', branch);
  if (!ref) return refuse(`There’s no branch named “${branch}”.`);
  if ((ref.upstream ?? null) === upstream) {
    return refuse(upstream ? `“${branch}” is linked to “${upstream}” already.` : `“${branch}” isn’t linked to a remote branch.`, 'Choose another one.');
  }
  const target = upstream === null ? null : findRef(state, 'remote', upstream);
  if (upstream !== null && !target) return refuse(`There’s no remote branch named “${upstream}”.`, 'Fetch first if it’s new.');
  return accept({
    title: 'Link to a remote branch',
    summary: target
      ? `“${branch}” pulls from “${target.name}” from now on, and compares itself with it. No commits move.`
      : `“${branch}” is no longer linked to “${ref.upstream}”. Both branches stay as they are.`,
    steps: [
      target
        ? step(['branch', `--set-upstream-to=${refArgument(state, target)}`, branch], 'Remembers which remote branch belongs to it.')
        : step(['branch', '--unset-upstream', branch], 'Forgets which remote branch belongs to it.'),
    ],
    risk: 'safe',
    undo: { available: false, note: 'You can change this again at any time.' },
    confirmLabel: target ? 'Link branch' : 'Remove link',
    doneMessage: target ? `Linked ${branch} to ${target.name}.` : `${branch} isn’t linked to a remote branch anymore.`,
    restorePoint: false,
    state,
  });
}
