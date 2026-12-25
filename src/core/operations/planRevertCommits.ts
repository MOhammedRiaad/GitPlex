import type { CommitSummary, OperationRequest } from '../../shared/types';
import type { Repository } from '../git/repository';
import type { PlanContext } from './context';
import { accept, countCommits, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** The commits to revert, newest first. Leaves out those that HEAD doesn’t have. */
export async function commitsToRevert(repo: Repository, head: string, commits: readonly string[]): Promise<CommitSummary[]> {
  const [{ items }, { stdout }] = await Promise.all([
    repo.commits(['--ignore-missing', '--no-walk=unsorted', ...commits], commits.length),
    // Dates can be wrong, so go by which commit builds on which.
    repo.read(['rev-list', '--topo-order', head]),
  ]);
  const order = new Map(stdout.split('\n').map((oid, index) => [oid, index]));
  return items.filter(({ oid }) => order.has(oid)).sort((a, b) => order.get(a.oid)! - order.get(b.oid)!);
}

/** Does the opposite of several commits, each with a new one. The newest goes first, as if going back in time. */
export function planRevertCommits({ commits }: Extract<OperationRequest, { type: 'revertCommits' }>, context: PlanContext): Planned {
  const { state, reverting } = context;
  if (!state.head.oid) return refuse('There are no commits yet.');
  if (commits.length === 0) return refuse('Choose the commits to revert.');
  if (new Set(commits).size !== commits.length) return refuse('Each commit can only be reverted once.');
  if (reverting.length < commits.length) {
    return refuse('Some of these commits aren’t part of the current branch.', 'Close this and choose them again.');
  }
  const merges = reverting.some(({ parents }) => parents.length > 1);
  const count = countCommits(commits.length);
  const label = commits.length === 1 ? `Revert “${shorten(reverting[0]!.subject || '(no message)')}”` : `Revert ${count}`;
  return accept({
    title: 'Revert commits',
    summary: `Adds a new commit for each of these ${count === '1 commit' ? 'one' : commits.length}, which does the opposite. The originals stay in the history, so this is safe on shared branches. If newer changes overlap, Git stops and asks you.`,
    steps: [
      step(
        ['revert', '--no-edit', ...(merges ? ['--mainline', '1'] : []), ...reverting.map(({ oid }) => oid)],
        `Reverses the changes, the newest first.${merges ? ' For a merge, that’s everything it brought in.' : ''} Leaves out commits whose changes are already gone.`,
      ),
    ],
    risk: 'safe',
    commits: { heading: 'Commits to revert, newest first', items: reverting.slice(0, 20), total: reverting.length },
    undo: UNDO_YES,
    confirmLabel: `Revert ${count}`,
    label,
    doneMessage: `Reverted ${count}.`,
    state,
  });
}
