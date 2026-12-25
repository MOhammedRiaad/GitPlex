import type { OperationRequest } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import type { PlanContext } from './context';
import { accept, countCommits, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** Copies several commits from another branch to the current one, in the order they were made. */
export function planCopyCommits({ commits }: Extract<OperationRequest, { type: 'copyCommits' }>, context: PlanContext): Planned {
  const { state, copying, gitVersion } = context;
  if (!state.head.oid) return refuse('Make your first commit before copying others.');
  if (commits.length === 0) return refuse('Choose the commits to copy.');
  if (new Set(commits).size !== commits.length) return refuse('Each commit can only be copied once.');
  const items = copying?.found ?? [];
  if (items.length < commits.length) return refuse('One of these commits wasn’t found.', 'Close this and choose them again.');
  const into = state.head.branch ? `“${state.head.branch}”` : 'the current commit';
  for (const commit of items) {
    const subject = shorten(commit.subject || '(no message)');
    if (copying!.present.has(commit.oid)) return refuse(`${into} already has “${subject}”.`, 'Leave it out.');
    if (commit.parents.length > 1) return refuse(`“${subject}” is a merge.`, 'Leave it out, or copy it on its own from the graph.');
  }
  const count = countCommits(commits.length);
  return accept({
    title: 'Copy commits',
    summary: `Adds a copy of ${count} to ${into}, one after the other. The originals stay where they are. If changes overlap, Git stops and asks you. Git calls this a cherry-pick.`,
    steps: [
      step(
        // Older versions stop at a commit like that, and the service skips it.
        ['cherry-pick', ...(versionAtLeast(gitVersion, 2, 45) ? ['--empty=drop'] : []), ...items.map(({ oid }) => oid)],
        `Applies the same changes as new commits. Leaves out commits whose changes ${into} already has.`,
      ),
    ],
    risk: 'safe',
    commits: { heading: 'Commits to copy, oldest first', items: items.slice(0, 20), total: items.length },
    undo: UNDO_YES,
    confirmLabel: `Copy ${count}`,
    label: `Copy ${count}`,
    doneMessage: `Copied ${count}.`,
    state,
  });
}
