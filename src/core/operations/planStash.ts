import { branchNameConflict, branchNameProblem } from '../../shared/branchName';
import type { FileChange, OperationRequest, PlanStep, RepoState } from '../../shared/types';
import type { PlanContext } from './context';
import {
  accept,
  conflictNotice,
  countFiles,
  fitsOneCommand,
  hasTrackedChanges,
  localNames,
  orphanNotice,
  outsideFlag,
  type Planned,
  refuse,
  replacement,
  shorten,
  step,
  touchedPaths,
  UNDO_YES,
  withPaths,
} from './planning';

/** Putting changes aside and bringing them back. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

const isNew = (file: FileChange) => file.kind === 'untracked';

export function planStash(request: Request<'stash'>, context: PlanContext): Planned {
  const { state, unrecoverable } = context;
  if (!state.head.oid) return refuse('Make your first commit before stashing.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  const tracked = [...state.staged, ...state.unstaged.filter((file) => !isNew(file))];
  // A trailing slash marks a repository inside this one, which Git leaves out.
  const created = state.unstaged.filter((file) => isNew(file) && !file.path.endsWith('/'));
  const everything = [...tracked, ...created];
  let picked = request.untracked ? everything : tracked;
  if (request.paths) {
    const chosen = new Set(request.paths);
    picked = everything.filter((file) => chosen.has(file.path));
    if (chosen.size === 0) return refuse('Choose at least one file.');
    if (new Set(picked.map((file) => file.path)).size < chosen.size) {
      return refuse('Some of these files have no changes anymore.', 'Close this and choose again.');
    }
  }
  if (picked.length === 0) {
    return created.length > 0
      ? refuse('All your changes are in new files.', 'Include new files to stash them.')
      : refuse('There are no changes to stash.');
  }
  const name = request.message.replace(/[\r\n]+/g, ' ').trim();
  const push = (untracked: boolean) => [
    'stash',
    'push',
    ...(untracked ? ['--include-untracked'] : []),
    ...(name ? ['--message', name] : []),
  ];
  const paths = [...new Set(picked.map((file) => file.path))];
  const partial = request.paths && picked.length < everything.length ? planPart(picked, everything, push, context) : null;
  if (partial && 'problem' in partial) return refuse(partial.problem, partial.suggestion);
  const hasNew = picked.some(isNew);
  const large = hasNew ? unrecoverable.filter((path) => paths.includes(path)) : [];
  return accept({
    title: 'Stash your changes',
    summary: partial
      ? 'Puts the changes in these files aside. Your other changes stay where they are. Bring them back whenever you’re ready.'
      : 'Puts your changes aside, so your files match the last commit. Bring them back whenever you’re ready.',
    steps: partial?.steps ?? [
      step(push(request.untracked || hasNew), 'Saves the changes in the stash and takes them out of your files.'),
    ],
    risk: 'safe',
    warnings: [
      ...(partial?.warnings ?? []),
      ...(!request.paths && !request.untracked && created.length > 0
        ? [`${countFiles(created)} Git isn’t tracking yet will stay where they are.`]
        : []),
    ],
    // Someone who chose the files has them in front of them already.
    ...(request.paths ? {} : { files: { heading: 'Changes to put aside', paths } }),
    undo:
      large.length > 0
        ? { available: false, note: `${large.join(', ')} is too large for undo. Bring the stash back instead.` }
        : UNDO_YES,
    confirmLabel: 'Stash changes',
    label: name ? `Stash “${shorten(name)}”` : `Stash ${countFiles(paths)}`,
    doneMessage: partial ? `${countFiles(paths)} went into the stash.` : 'Your changes are in the stash.',
    state,
  });
}

/**
 * Stashes some of the changed files. Git copies everything that’s staged into a stash, also from files
 * that aren’t part of it, and can’t find the old name of a staged rename. So those get unstaged first,
 * and what isn’t part of the stash gets staged again afterwards.
 */
function planPart(
  picked: readonly FileChange[],
  everything: readonly FileChange[],
  push: (untracked: boolean) => string[],
  context: PlanContext,
): { steps: PlanStep[]; warnings: string[] } | { problem: string; suggestion: string } {
  const { state } = context;
  const own = new Set(touchedPaths(picked));
  const others = everything.filter((file) => !own.has(file.path));
  const clash = replacement(own, touchedPaths(others));
  if (clash) return { problem: `“${clash[0]}” and “${clash[1]}” replace each other.`, suggestion: 'Choose both or neither.' };
  if (!fitsOneCommand(own)) {
    return { problem: 'These are too many files for one command.', suggestion: 'Choose fewer, or stash everything.' };
  }
  const stagedOthers = state.staged.filter((file) => !own.has(file.path));
  const renamed = state.staged.filter((file) => own.has(file.path) && file.kind === 'renamed');
  // Only some of their lines may be staged, and there’s no command to stage just those again.
  const edited = new Set(state.unstaged.map((file) => file.path));
  const [mixed, whole] = [
    stagedOthers.filter((file) => edited.has(file.path)),
    stagedOthers.filter((file) => !edited.has(file.path)),
  ];
  return {
    steps: [
      ...withPaths(
        ['reset', '--quiet', '--'],
        touchedPaths([...stagedOthers, ...renamed]),
        'Unstages these for a moment. Otherwise Git would mix them up with the stash.',
      ),
      step(
        [...push(renamed.length > 0 || picked.some(isNew)), '--', ...own],
        'Saves the changes in these files in the stash and takes them out of your files.',
      ),
      ...withPaths(['add', '--force', ...outsideFlag(context), '--'], touchedPaths(whole), 'Stages the other files again.'),
    ],
    warnings:
      mixed.length > 0
        ? [`${mixed.map((file) => file.path).join(', ')} won’t be staged anymore. The changes stay in your files.`]
        : [],
  };
}

export function describeStash(stash: { name: string | null; branch: string | null }): string {
  return stash.name ?? (stash.branch ? `Changes from ${stash.branch}` : 'Unnamed changes');
}

function findStash(state: RepoState, oid: string) {
  const index = state.stashes.findIndex((stash) => stash.oid === oid);
  return index === -1 ? null : { position: `stash@{${index}}`, name: shorten(describeStash(state.stashes[index]!)) };
}

export function planApplyStash(request: Request<'applyStash'>, context: PlanContext): Planned {
  const { state, stashFiles, pick } = context;
  const stash = findStash(state, request.stash);
  if (!stash) return refuse('That stash no longer exists.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  const notice = conflictNotice(pick?.conflicts ?? null);
  return accept({
    title: 'Bring back stashed changes',
    summary: `Puts the changes from “${stash.name}” back into your files${request.keep ? ' and keeps the stash' : ' and removes the stash'}.`,
    steps: [
      step(
        ['stash', request.keep ? 'apply' : 'pop', stash.position],
        request.keep ? 'Applies the changes.' : 'Applies the changes, then removes the stash if that worked.',
      ),
    ],
    files: { heading: 'Files in this stash', paths: stashFiles },
    ...notice,
    warnings: notice.risk === 'caution' ? [...notice.warnings, 'With conflicts, the stash stays in the list.'] : [],
    undo: UNDO_YES,
    confirmLabel: 'Bring back',
    label: `Bring back “${stash.name}”`,
    doneMessage: `Brought back “${stash.name}”.`,
    state,
  });
}

export function planDropStash(request: Request<'dropStash'>, { state, stashFiles }: PlanContext): Planned {
  const stash = findStash(state, request.stash);
  if (!stash) return refuse('That stash no longer exists.');
  return accept({
    title: 'Delete a stash',
    summary: `Deletes “${stash.name}” and the changes in it.`,
    steps: [step(['stash', 'drop', stash.position], 'Removes the stash from the list.')],
    risk: 'danger',
    files: { heading: 'Files in this stash', paths: stashFiles },
    undo: UNDO_YES,
    confirmLabel: 'Delete stash',
    label: `Delete stash “${stash.name}”`,
    doneMessage: `Deleted “${stash.name}”.`,
    state,
  });
}

/** What’s needed to get single files out of a stash, or to bring it back on a new branch. */
export interface StashFacts {
  /** Files the stash changed that differ from the ones on disk. */
  different: string[];
  /** Of all files in the stash, the ones Git wasn’t tracking. */
  untracked: string[];
  /** Repositories of their own, and files that the stash deletes. */
  unavailable: string[];
  /** Files on disk, not tracked, where the stash has new ones. */
  occupied: string[];
}

export function planTakeStashed(request: Request<'takeStashed'>, context: PlanContext): Planned {
  const { state, stashFiles, stashed, unrecoverable } = context;
  const stash = findStash(state, request.stash);
  if (!stash || !stashed) return refuse('That stash no longer exists.');
  if (state.conflicted.some((file) => request.paths.includes(file.path))) {
    return refuse('That file still has conflicts.', 'Resolve and stage it first.');
  }
  const available = stashFiles.filter((path) => request.paths.includes(path) && !stashed.unavailable.includes(path));
  if (available.length === 0) return refuse('The stash doesn’t have a version of that file.');
  const untracked = available.filter((path) => stashed.untracked.includes(path));
  const tracked = available.filter((path) => stashed.different.includes(path) && !untracked.includes(path));
  const files = [...tracked, ...untracked];
  if (files.length === 0) return refuse('You already have that version.');
  const edited = new Set([...state.staged, ...state.unstaged].map((file) => file.path));
  const replaced = files.filter((path) => edited.has(path));
  const lost = files.filter((path) => unrecoverable.includes(path));
  const one = files.length === 1;
  const explanation = 'Copies the stashed version into your files.';
  return accept({
    title: one ? 'Get a file out of a stash' : 'Get files out of a stash',
    summary: `Puts ${one ? `“${files[0]}”` : countFiles(files)} back as ${one ? 'it is' : 'they are'} in “${stash.name}”. The stash stays, with everything in it.`,
    steps: [
      ...withPaths(['restore', `--source=${stash.position}`, '--worktree', '--'], tracked, explanation),
      ...withPaths(['restore', `--source=${stash.position}^3`, '--worktree', '--'], untracked, `${explanation} Git keeps new files in a separate place in the stash.`),
    ],
    risk: lost.length > 0 ? 'danger' : replaced.length > 0 ? 'caution' : 'safe',
    warnings: [
      ...(replaced.length > 0 ? [`This replaces your uncommitted changes in ${replaced.join(', ')}.`] : []),
      ...(lost.length > 0 ? [`Undo can’t bring back ${lost.join(', ')}, because it’s larger than the restore point limit.`] : []),
    ],
    files: { heading: one ? 'File to get' : 'Files to get', paths: files },
    undo: lost.length > 0 ? { available: true, note: 'You can undo this, except for the large files named above.' } : UNDO_YES,
    confirmLabel: one ? 'Get this file' : 'Get these files',
    label: `Get ${one ? files[0]! : countFiles(files)} from “${stash.name}”`,
    doneMessage: `Got ${one ? files[0]! : countFiles(files)} from “${stash.name}”.`,
    state,
  });
}

/** Always fits, because the branch starts where the stash was made. */
export function planBranchFromStash(request: Request<'branchFromStash'>, context: PlanContext): Planned {
  const { state, target, stashFiles, stashed, orphans } = context;
  const stash = findStash(state, request.stash);
  if (!stash || !target || !stashed) return refuse('That stash no longer exists.');
  if (hasTrackedChanges(state)) return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');
  const problem = branchNameProblem(request.name) ?? branchNameConflict(request.name, localNames(state));
  if (problem) return refuse(problem);
  if (stashed.occupied.length > 0) {
    const listed = stashed.occupied.slice(0, 5).join(', ') + (stashed.occupied.length > 5 ? ` and ${stashed.occupied.length - 5} more` : '');
    return refuse(`The stash has new files where you already have some: ${listed}.`, 'Move or delete yours first.');
  }
  const notice = orphanNotice(orphans, 'safe');
  return accept({
    title: 'Bring back a stash on a new branch',
    summary: `Creates “${request.name}” at “${shorten(target.subject || '(no message)')}”, the commit you were on when you made “${stash.name}”. Then it puts the changes back and removes the stash. They always fit there, even if your branch has moved on.`,
    steps: [step(['stash', 'branch', request.name, stash.position], 'Creates the branch, switches to it, and applies the stash.')],
    files: { heading: 'Files in this stash', paths: stashFiles },
    ...notice,
    undo: UNDO_YES,
    confirmLabel: 'Create branch',
    label: `Bring back “${stash.name}” on ${shorten(request.name, 30)}`,
    doneMessage: `Your stashed changes are on the new branch ${request.name}.`,
    state,
  });
}
