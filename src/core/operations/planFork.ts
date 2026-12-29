import { forkTarget } from '../../shared/fork';
import type { OperationRequest, PlanStep } from '../../shared/types';
import { findRef, type PlanContext } from './context';
import { accept, carriesChanges, countCommits, type Planned, refuse, step, UNDO_YES } from './planning';
import { openElsewhere } from './planWorktrees';

/** Brings a branch of a fork up to date with the original project, and then the fork itself. */
export function planUpdateFork({ from, branch, push }: Extract<OperationRequest, { type: 'updateFork' }>, context: PlanContext): Planned {
  const { state, fork } = context;
  const { remotes, head } = state;
  if (remotes.length < 2) {
    return refuse('This needs two remotes: your own copy, and the original project.', 'Connect to the original project under Project setup first. People often call it “upstream”.');
  }
  if (!remotes.includes(from)) return refuse(`There’s no remote named “${from}”.`);
  if (from.startsWith('-')) return refuse(`The remote name “${from}” starts with a dash, so GitPlex won’t fetch from it.`);
  const ref = findRef(state, 'local', branch);
  if (!ref) return refuse(`There’s no branch named “${branch}”.`, 'Switch to it first, to get your own copy of it.');
  const here = head.branch === branch;
  const other = here ? null : openElsewhere(state, branch);
  if (other) return refuse(`“${branch}” is open in the folder “${other.name}”.`, 'Update it there instead.');
  const own = forkTarget(remotes, from, ref);
  if (push && own?.startsWith('-')) return refuse(`The remote name “${own}” starts with a dash, so GitPlex won’t push to it.`);
  const sends = push && own !== null;
  const source = `${from}/${branch}`;
  const [full, tracked] = [`refs/heads/${branch}`, `refs/remotes/${source}`];
  const { ahead = 0, incoming } = fork ?? {};
  const news = incoming && incoming.total > 0 ? ` (${countCommits(incoming.total)} at the last fetch)` : '';
  const get: PlanStep[] = here
    ? [
        step(['fetch', from, `+${full}:${tracked}`], 'Downloads new commits of the original project.'),
        step(['merge', '--ff-only', tracked], 'Moves your branch forward to them, and only does that when it has no commits of its own.'),
      ]
    : [step(['fetch', from, `${full}:${full}`], 'Downloads new commits of the original project, and moves the branch only if it has none of its own.')];
  return accept({
    title: 'Update a fork',
    summary: `Gets what’s new in “${source}”${news}, and moves “${branch}” forward to it.${sends ? ` Then it sends that to your own copy on “${own}”.` : ''}${
      here ? carriesChanges(state) : ' You stay where you are, and your files don’t change.'
    }`,
    steps: [...get, ...(sends ? [step(['push', own, `${full}:${full}`], 'Uploads the branch to your own copy.')] : [])],
    risk: ahead > 0 ? 'caution' : 'safe',
    warnings:
      ahead > 0
        ? [`“${branch}” has ${countCommits(ahead)} that “${source}” didn’t have at the last fetch. If ${ahead === 1 ? 'it’s' : 'they’re'} yours, this stops and changes nothing. Move ${ahead === 1 ? 'it' : 'them'} to a new branch first.`]
        : [],
    ...(incoming && incoming.total > 0 ? { commits: { heading: 'New in the original project at the last fetch', ...incoming } } : {}),
    undo: sends ? { available: true, note: `Undo moves the branch back on this computer. What went to “${own}” stays there.` } : UNDO_YES,
    confirmLabel: 'Update fork',
    label: `Update ${branch} from ${from}`,
    doneMessage: `${branch} has everything from ${source}${sends ? `, and so does ${own}` : ''}.`,
    state,
  });
}
