import { branchNameConflict, branchNameProblem } from '../../shared/branchName';
import { hidePassword } from '../../shared/quote';
import type { OperationRequest } from '../../shared/types';
import { findRef, type PlanContext } from './context';
import { accept, countCommits, type Planned, refuse, splitRemoteBranch, step } from './planning';

/** Remotes: the places a repository exchanges commits with. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

const PASSWORD_WARNING =
  'There’s a password or token in this address. Git saves it in a file that anyone who can open this folder can read. Leave it out, and Git asks you to sign in instead.';

export function addressProblem(url: string): Planned | null {
  if (!url) return refuse('Enter the address of the repository.', 'It’s the one you’d use to clone it.');
  // eslint-disable-next-line no-control-regex
  if (url.startsWith('-') || /[\u0000-\u001f\x7f]/.test(url)) return refuse('That isn’t the address of a repository.');
  // Git treats `<helper>::<address>` as an external remote helper program to run.
  if (/^[^/:]+::/.test(url)) return refuse('GitPlex doesn’t use this kind of address.', 'Use one that starts with https:// or ssh://.');
  return null;
}

const hasPassword = (url: string) => hidePassword(url) !== url;

export function planAddRemote(request: Request<'addRemote'>, { state }: PlanContext): Planned {
  const name = request.name.trim();
  const url = request.url.trim();
  const problem = branchNameProblem(name, 'remote') ?? branchNameConflict(name, state.remotes, 'remote');
  if (problem) return refuse(problem);
  const wrong = addressProblem(url);
  if (wrong) return wrong;
  return accept({
    title: 'Connect to a remote',
    summary: `Remembers this address as “${name}”, so that you can push to it and pull from it. Nothing is uploaded yet.`,
    steps: [step(['remote', 'add', name, url], 'Saves the name and the address.')],
    risk: 'safe',
    warnings: hasPassword(url) ? [PASSWORD_WARNING] : [],
    undo: { available: false, note: 'You can change or remove it at any time.' },
    confirmLabel: 'Connect',
    doneMessage: `Connected to “${name}”. Publish your branch to upload it.`,
    restorePoint: false,
    state,
  });
}

export function planEditRemote(request: Request<'editRemote'>, { state, remotes }: PlanContext): Planned {
  const remote = remotes.find((candidate) => candidate.name === request.remote);
  if (!remote) return refuse(`There’s no remote named “${request.remote}”.`);
  const name = request.name.trim();
  const url = request.url.trim();
  const others = state.remotes.filter((other) => other !== remote.name);
  const isRenamed = name !== remote.name;
  const problem = isRenamed ? (branchNameProblem(name, 'remote') ?? branchNameConflict(name, others, 'remote')) : null;
  if (problem) return refuse(problem);
  // Passwords are hidden before the form shows them, so the same text means the same address.
  const isMoved = url !== remote.url;
  if (!isRenamed && !isMoved) return refuse('Nothing to change yet.', 'Enter another name or address.');
  const wrong = isMoved ? addressProblem(url) : null;
  if (wrong) return wrong;
  if (isMoved && url.includes('•••')) {
    return refuse('The password in this address is hidden.', 'Enter the whole address again, best without a password.');
  }
  return accept({
    title: 'Change a remote',
    summary: [
      isRenamed && `Renames “${remote.name}” to “${name}”. Your branches stay linked to it.`,
      isMoved && `${isRenamed ? 'Then uses' : `Uses`} another address for it from now on.`,
    ]
      .filter(Boolean)
      .join(' '),
    steps: [
      ...(isRenamed ? [step(['remote', 'rename', remote.name, name], 'Renames it, together with its branches here.')] : []),
      ...(isMoved ? [step(['remote', 'set-url', name, url], 'Saves the new address.')] : []),
    ],
    risk: 'safe',
    warnings: [
      ...(isMoved && hasPassword(url) ? [PASSWORD_WARNING] : []),
      ...(isMoved && remote.pushUrl ? [`Pushes still go to ${remote.pushUrl}, which is set separately.`] : []),
    ],
    undo: { available: false, note: 'You can change it back at any time.' },
    confirmLabel: 'Save',
    doneMessage: `Changed “${name}”.`,
    restorePoint: false,
    state,
  });
}

export function planRemoveRemote(request: Request<'removeRemote'>, { state, remotes, orphans }: PlanContext): Planned {
  const remote = remotes.find((candidate) => candidate.name === request.remote);
  if (!remote) return refuse(`There’s no remote named “${request.remote}”.`);
  if (remote.name.startsWith('-')) return refuse(`The remote name “${remote.name}” starts with a dash, so GitPlex won’t change it.`);
  const linked = state.refs.filter(
    (ref) => ref.kind === 'local' && ref.upstream && splitRemoteBranch(state, ref.upstream)?.remote === remote.name,
  );
  return accept({
    title: 'Disconnect from a remote',
    summary: `Forgets “${remote.name}” on this computer. The repository at ${remote.url || 'its address'} stays as it is.`,
    steps: [step(['remote', 'remove', remote.name], 'Removes the address and what was fetched from there.')],
    risk: 'caution',
    warnings: [
      ...(linked.length > 0
        ? [`${linked.map((ref) => `“${ref.name}”`).join(', ')} won’t be linked to a remote branch anymore.`]
        : []),
      ...(orphans.total > 0
        ? [`${countCommits(orphans.total)} ${orphans.total === 1 ? 'is' : 'are'} only on its branches, so you won’t see ${orphans.total === 1 ? 'it' : 'them'} here anymore.`]
        : []),
    ],
    undo: { available: false, note: 'To take this back, connect to the same address again and fetch.' },
    confirmLabel: 'Disconnect',
    doneMessage: `Disconnected from “${remote.name}”.`,
    restorePoint: false,
    state,
  });
}

export function planDeleteRemoteBranch(request: Request<'deleteRemoteBranch'>, { state, orphans }: PlanContext): Planned {
  const ref = findRef(state, 'remote', request.branch);
  if (!ref) return refuse(`There’s no remote branch named “${request.branch}”.`);
  const parts = splitRemoteBranch(state, ref.name);
  if (!parts) return refuse(`The remote for “${ref.name}” no longer exists.`);
  const { remote, branch } = parts;
  if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t push to it.`);
  const losesCommits = orphans.total > 0;
  const linked = state.refs.filter((other) => other.kind === 'local' && other.upstream === ref.name);
  return accept({
    title: 'Delete a branch on the remote',
    summary: `Deletes “${branch}” on “${remote}” for everyone. ${
      losesCommits
        ? `${countCommits(orphans.total)} ${orphans.total === 1 ? 'exists' : 'exist'} nowhere else that this computer knows of.`
        : 'You still have all of its commits here.'
    }`,
    steps: [
      step(
        // Naming the commit protects what others pushed since the last fetch.
        ['push', `--force-with-lease=refs/heads/${branch}:${ref.oid}`, remote, '--delete', `refs/heads/${branch}`],
        'Deletes the branch there, but only if nobody pushed to it since your last fetch.',
      ),
    ],
    risk: 'danger',
    warnings: linked.map((other) => `Your branch “${other.name}” is linked to it.`),
    ...(losesCommits ? { commits: { heading: 'Commits only on this branch', ...orphans } } : {}),
    undo: {
      available: false,
      note: losesCommits
        ? 'Undo can’t bring it back. To keep the commits, create your own branch from it first.'
        : 'Undo can’t bring it back, but you can publish a branch with the same commits again.',
    },
    confirmLabel: 'Delete for everyone',
    doneMessage: `Deleted ${branch} on ${remote}.`,
    restorePoint: false,
    state,
  });
}
