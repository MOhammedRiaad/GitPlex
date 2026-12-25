import type { OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, countFiles, type Planned, refuse, shorten, UNDO_YES, withPaths } from './planning';

/** Files as they are in another commit. */
export interface VersionFacts {
  /** Of the requested files, the ones that commit has. */
  present: string[];
  /** Repositories of their own, which only have a commit ID there. */
  submodules: string[];
  /** Files that are different now. */
  different: string[];
  /** Files that Git tracks now. */
  tracked: string[];
}

export function planTakeVersion(
  { paths }: Extract<OperationRequest, { type: 'takeVersion' }>,
  { state, target, version, unrecoverable }: PlanContext,
): Planned {
  if (!target || !version) return refuse('That commit wasn’t found.');
  if (!state.head.oid) return refuse('Make your first commit before getting files from another one.');
  const present = paths.filter((path) => version.present.includes(path));
  if (present.length === 0) {
    const nested = paths.find((path) => version.submodules.includes(path));
    if (nested) return refuse(`“${nested}” is a repository of its own.`, 'Open its folder to choose a version there.');
    return refuse('That commit doesn’t have this file.');
  }
  const files = present.filter((path) => version.different.includes(path));
  if (files.length === 0) return refuse('You already have that version.');
  const edited = [...state.staged, ...state.unstaged].map((file) => file.path);
  const replaced = files.filter((path) => edited.includes(path));
  const lost = files.filter((path) => unrecoverable.includes(path));
  const subject = shorten(target.subject || '(no message)');
  const onDisk = new Set(state.unstaged.filter((file) => file.kind !== 'deleted').map((file) => file.path));
  const isGone = files.every((path) => !version.tracked.includes(path) && !onDisk.has(path));
  const one = files.length === 1;
  return accept({
    title: isGone ? `Bring back ${one ? 'a file' : 'some files'}` : one ? 'Get another version of a file' : 'Get another version of some files',
    summary: `${
      isGone ? `Puts back ${one ? `“${files[0]}” as it was` : `${countFiles(files)} as they were`} in “${subject}”,` : `Replaces ${countFiles(files)} with the version from “${subject}”`
    } and stages ${one ? 'it' : 'them'}. Your branches and commits stay the same.`,
    steps: withPaths(
      ['restore', `--source=${target.oid}`, '--staged', '--worktree', '--'],
      files,
      'Copies that version into your files and the staging area.',
    ),
    risk: lost.length > 0 ? 'danger' : replaced.length > 0 ? 'caution' : 'safe',
    warnings: [
      ...(replaced.length > 0 ? [`This replaces your uncommitted changes in ${replaced.join(', ')}.`] : []),
      ...(lost.length > 0 ? [`Undo can’t bring back ${lost.join(', ')}, because it’s larger than the restore point limit.`] : []),
    ],
    files: { heading: isGone ? 'Files to bring back' : 'Files to replace', paths: files },
    undo: lost.length > 0 ? { available: true, note: 'You can undo this, except for the large files named above.' } : UNDO_YES,
    confirmLabel: isGone ? 'Bring back' : 'Get this version',
    label: `${isGone ? 'Bring back' : 'Get'} ${one ? files[0]! : countFiles(files)} from “${subject}”`,
    doneMessage: `${isGone ? 'Brought back' : 'Got'} ${countFiles(files)} from “${subject}”.`,
    state,
  });
}
