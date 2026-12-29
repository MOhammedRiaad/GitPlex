import { branchNameConflict, branchNameProblem } from '../../shared/branchName';
import type { OperationRequest } from '../../shared/types';
import { isObjectId } from '../git/repository';
import type { PlanContext } from './context';
import { accept, countCommits, localNames, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/**
 * Moves the newest commits from the current branch to a new one, for when they were made on the
 * wrong branch. The files on disk don’t change, because the new branch is checked out afterwards.
 */
export function planMoveCommits({ commit, name }: Extract<OperationRequest, { type: 'moveCommits' }>, context: PlanContext): Planned {
  const { state, target, outgoing, onMainLine, rewritesPublished } = context;
  const { branch, oid: head } = state.head;
  if (!head) return refuse('There are no commits to move yet.');
  if (!branch) return refuse('You’re not on a branch, so there’s nothing to move the commits from.', 'Create a branch here to keep them.');
  if (branch.startsWith('-')) return refuse(`The branch name “${branch}” starts with a dash, so GitPlex won’t move commits from it.`);
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve them first.');
  if (commit === '') return refuse('Choose the first commit to move.');
  if (!isObjectId(commit) || !target) return refuse('That commit wasn’t found.');
  if (!target.inHead) return refuse(`That commit isn’t part of “${branch}”.`, 'Switch to its branch first.');
  if (!onMainLine) return refuse('That commit came in with a merge.', 'Choose the merge itself, or a commit after it.');
  const parent = target.parents[0];
  if (!parent) return refuse(`That’s the first commit of the project, so “${branch}” would be empty.`, 'Choose a newer one, or create a branch and leave the commits on both.');
  const problem = branchNameProblem(name) ?? branchNameConflict(name, localNames(state));
  if (problem) return refuse(problem);
  const count = countCommits(outgoing.total);
  const verb = outgoing.total === 1 ? 'moves' : 'move';
  return accept({
    title: 'Move commits to a new branch',
    summary: `${count} ${verb} from “${branch}” to the new branch “${name}”, and you switch to it. Your files stay exactly as they are, with any changes you haven’t committed.`,
    steps: [
      step(['switch', '--create', name], 'Creates the new branch with all your commits, and switches to it.'),
      step(['branch', '--force', branch, parent], `Moves “${branch}” back to the commit before them.`),
    ],
    risk: 'caution',
    warnings: rewritesPublished
      ? [`Some of these commits are already on a remote. “${branch}” there still has them, so the next pull brings them back. To remove them there, revert them, or force push “${branch}”.`]
      : [],
    commits: { heading: 'Commits to move', ...outgoing },
    undo: UNDO_YES,
    confirmLabel: 'Move commits',
    label: `Move ${count} from ${shorten(branch, 30)} to ${shorten(name, 30)}`,
    doneMessage: `Moved ${count} to ${name}.`,
    state,
  });
}
