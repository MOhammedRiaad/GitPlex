import type { KeepChanges, OperationRequest } from '../../shared/types';
import { isObjectId } from '../git/repository';
import type { PlanContext } from './context';
import { accept, countCommits, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** Makes the current branch point at another commit, which Git calls a reset. */

const WAYS: Record<KeepChanges, { flag: string; files: string; explanation: string }> = {
  staged: {
    flag: '--soft',
    files: 'Your files don’t change. What’s different from that commit shows up as staged changes.',
    explanation: 'Moves the branch, and leaves your files and what’s staged alone.',
  },
  unstaged: {
    flag: '--mixed',
    files: 'Your files don’t change. What’s different from that commit shows up as changes that aren’t staged.',
    explanation: 'Moves the branch and unstages everything, but leaves your files alone.',
  },
  uncommitted: {
    flag: '--keep',
    files: 'Your files change to match that commit. Changes you haven’t committed stay.',
    explanation: 'Moves the branch and updates your files. Git stops if that would overwrite an uncommitted change.',
  },
  nothing: {
    flag: '--hard',
    files: 'Your files change to match that commit exactly, and changes you haven’t committed are gone.',
    explanation: 'Moves the branch and overwrites your files.',
  },
};

function namely(count: number, total: number): string {
  if (count < total) return `${count} of these commits`;
  return count === 1 ? 'this commit' : 'these commits';
}

export function planMoveBranch(request: Extract<OperationRequest, { type: 'moveBranch' }>, context: PlanContext): Planned {
  const { state, target, outgoing, incoming, orphans, rewritesPublished } = context;
  const { branch } = state.head;
  if (!isObjectId(request.commit) || !target) return refuse('That commit wasn’t found.');
  if (!branch) return refuse('You’re not on a branch, so there’s nothing to move.', 'Switch to a branch first.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  if (target.oid === state.head.oid) return refuse(`“${branch}” is already there.`);
  const { flag, files, explanation } = WAYS[request.keep];
  const edits = [...state.staged, ...state.unstaged].filter((file) => file.kind !== 'untracked');
  const losesEdits = request.keep === 'nothing' && edits.length > 0;
  return accept({
    title: `Move “${shorten(branch, 30)}” to another commit`,
    summary: [
      `Makes “${branch}” point at “${shorten(target.subject)}”.`,
      outgoing.total > 0 && `${countCommits(outgoing.total)} ${outgoing.total === 1 ? 'leaves' : 'leave'} the branch.`,
      incoming.total > 0 && `${countCommits(incoming.total)} ${incoming.total === 1 ? 'joins' : 'join'} it.`,
      files,
    ]
      .filter(Boolean)
      .join(' '),
    steps: [step(['reset', '--quiet', flag, request.commit], explanation)],
    risk: losesEdits ? 'danger' : 'caution',
    warnings: [
      ...(rewritesPublished
        ? ['Some of the commits that leave are already on a remote. To make it match, you’d have to force push, which affects everyone who has them. Reverting is safer.']
        : []),
      ...(orphans.total > 0 ? [`No other branch has ${namely(orphans.total, outgoing.total)}. Undo or Recover can bring ${orphans.total === 1 ? 'it' : 'them'} back.`] : []),
    ],
    ...(losesEdits ? { files: { heading: 'Uncommitted changes to throw away', paths: [...new Set(edits.map((file) => file.path))] } } : {}),
    ...(outgoing.total > 0 ? { commits: { heading: 'Commits that leave the branch', ...outgoing } } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Move branch',
    label: `Move ${branch} to “${shorten(target.subject)}”`,
    doneMessage: `Moved ${branch} to “${shorten(target.subject)}”.`,
    state,
  });
}
