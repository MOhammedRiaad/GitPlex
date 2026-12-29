import type { OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, type Planned, refuse, step, UNDO_YES } from './planning';
import { cleanPath, pathProblem } from './planPastFile';

/** Between two names that are the same for the disk. */
const temporary = (name: string) => `${name}.gitplex-renaming`;

const quoted = (path: string) => `“${path}”`;

export function planRenameFile(request: Extract<OperationRequest, { type: 'renameFile' }>, { state, named }: PlanContext): Planned {
  const to = cleanPath(request.to);
  const problem = pathProblem(cleanPath(request.path)) ?? pathProblem(to);
  if (problem) return refuse(problem);
  if (!named?.target) return refuse('Choose a file first.');
  const { path, folder, tracked, nested, ignored, target } = named;
  if (tracked.length === 0) return refuse(`Git doesn’t track ${quoted(path)}.`, 'Rename it in the Explorer, or stage it first.');
  if (path === to) return refuse('That’s the name it already has.');
  if (nested) return refuse(`There’s a repository of its own in ${quoted(path)}.`, 'GitPlex can’t undo moving that. Use “git mv” in a terminal.');
  const inside = new Set(tracked.map((file) => file.path));
  if (state.conflicted.some((file) => inside.has(file.path))) return refuse(`${quoted(path)} still has conflicts.`, 'Resolve and stage them first.');
  if (state.unstaged.some((file) => file.kind === 'deleted' && inside.has(file.path))) {
    return refuse(folder ? `Some files in ${quoted(path)} are deleted.` : `${quoted(path)} is deleted.`, 'If you renamed it already, stage both the old and the new name. Otherwise discard that change first.');
  }
  if (folder && to.startsWith(`${path}/`)) return refuse('A folder can’t go into itself.');
  if (target.taken) return refuse(`${quoted(to)} already exists.`, 'Choose another name.');
  if (target.missing) return refuse(`There’s no folder ${quoted(target.missing)}.`, 'Create it first.');

  const what = folder ? 'folder' : 'file';
  const onlyCase = path.toLowerCase() === to.toLowerCase();
  const move = (from: string, into: string, explanation: string) => step(['mv', '--', from, into], explanation);
  const moved = path.slice(path.lastIndexOf('/') + 1) === to.slice(to.lastIndexOf('/') + 1);
  return accept({
    title: moved ? `Move a ${what}` : `Rename a ${what}`,
    summary: [
      `${moved ? 'Moves' : 'Renames'} ${quoted(path)} to ${quoted(to)}, on your disk and for Git, so its history stays easy to follow.`,
      onlyCase ? 'Windows and Mac often miss a change of only upper and lower case, but Linux doesn’t.' : '',
      'Mentions of it in other files stay as they are.',
    ].filter(Boolean).join(' '),
    steps: folder && onlyCase
      ? [
          move(path, temporary(to), 'Gives the folder another name first, because many disks take both names for the same.'),
          move(temporary(to), to, 'Gives it the new name.'),
        ]
      : [move(path, to, `Renames the ${what} and stages that.`)],
    risk: 'safe',
    warnings: ignored.length > 0 ? ['Files in it that Git ignores move too. Undo leaves those in the new place.'] : [],
    undo: UNDO_YES,
    confirmLabel: moved ? 'Move' : 'Rename',
    label: `${moved ? 'Move' : 'Rename'} ${path} to ${to}`,
    doneMessage: `${moved ? 'Moved' : 'Renamed'} it to ${to}. Commit that to share it.`,
    state,
  });
}

const RUNNABLE = '100755';

export function planSetRunnable({ runnable }: { runnable: boolean }, { state, named }: PlanContext): Planned {
  if (!named) return refuse('Choose a file first.');
  const { path } = named;
  const file = named.tracked.find((candidate) => candidate.path === path);
  if (named.folder) return refuse('That’s a folder.', 'Choose a file in it.');
  if (!file) return refuse(`Git doesn’t track ${quoted(path)}.`, 'Stage it first.');
  if (state.conflicted.some((candidate) => candidate.path === path)) return refuse(`${quoted(path)} still has conflicts.`, 'Resolve and stage them first.');
  if (!file.mode.startsWith('100')) return refuse('Only files can run.', `${quoted(path)} is a link or a repository.`);
  const change = state.unstaged.find((candidate) => candidate.path === path);
  if (change?.kind === 'deleted') return refuse(`${quoted(path)} is deleted.`, 'Discard that change first.');
  if ((file.mode === RUNNABLE) === runnable) return refuse(runnable ? 'It’s already marked as a program.' : 'It isn’t marked as a program.');
  return accept({
    title: runnable ? 'Let a file run as a program' : 'Stop a file from running as a program',
    summary: runnable
      ? `Marks ${quoted(path)} as a program. Without that, Mac and Linux answer “permission denied” when someone starts it. Windows doesn’t show this mark, but Git keeps it for the others.`
      : `Takes the mark off ${quoted(path)} that lets Mac and Linux start it as a program.`,
    steps: [step(['update-index', `--chmod=${runnable ? '+' : '-'}x`, '--', path], 'Changes the mark and stages that.')],
    marks: { path, runnable },
    risk: 'safe',
    warnings: change ? ['This also stages your changes in the file.'] : [],
    undo: UNDO_YES,
    confirmLabel: runnable ? 'Mark as program' : 'Remove the mark',
    label: `${runnable ? 'Mark' : 'Unmark'} ${path} as a program`,
    doneMessage: `${runnable ? 'Marked it as a program' : 'Removed the mark'}. Commit that to share it.`,
    state,
  });
}
