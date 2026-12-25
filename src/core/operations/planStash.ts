import type { FileChange, OperationRequest, PlanStep, RepoState } from '../../shared/types';
import type { PlanContext } from './context';
import {
  accept,
  conflictNotice,
  countFiles,
  fitsOneCommand,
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
