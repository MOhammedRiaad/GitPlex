import type { OperationRequest, RepoState } from '../../shared/types';
import type { Repository } from '../git/repository';
import type { PlanContext } from './context';
import { accept, defaultRemote, NO_REMOTE, type Planned, refuse, splitRemoteBranch, step } from './planning';

export interface CloneFacts {
  remote: string;
  /** Fetching gets every branch, and not only the one that was cloned. */
  everyBranch: boolean;
}

export async function readClone(repo: Repository, state: RepoState): Promise<CloneFacts | null> {
  const remote = (state.head.upstream && splitRemoteBranch(state, state.head.upstream)?.remote) || defaultRemote(state);
  if (!remote) return null;
  const { stdout } = await repo.read(['config', '--get-all', `remote.${remote}.fetch`], { okCodes: [0, 1] });
  return { remote, everyBranch: stdout.split('\n').some((line) => /^\+?refs\/(heads\/)?\*:/.test(line)) };
}

/** Downloads the commits that a shallow clone left out. */
export function planFullHistory({ branches }: Extract<OperationRequest, { type: 'getFullHistory' }>, { state, clone }: PlanContext): Planned {
  if (!state.shallow) return refuse('You already have the full history.');
  if (!clone) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  const { remote, everyBranch } = clone;
  if (remote.startsWith('-')) return refuse(`The name “${remote}” starts with a dash, so GitPlex won’t use it.`);
  const widen = branches && !everyBranch;
  return accept({
    title: 'Get the full history',
    summary: `Downloads the older commits from “${remote}”${widen ? ', and the other branches too' : ''}. In a big project, this can take a while. Your files and branches stay the same.`,
    steps: [
      ...(widen ? [step(['remote', 'set-branches', remote, '*'], 'Asks for every branch from now on. So far, this copy only gets one.')] : []),
      step(['fetch', '--unshallow', remote], 'Downloads all the commits that were left out.'),
    ],
    risk: 'safe',
    undo: { available: false, note: 'This only adds commits, so there’s nothing to undo.' },
    confirmLabel: 'Get full history',
    doneMessage: 'Got all the history that the remote has.',
    restorePoint: false,
    state,
  });
}
