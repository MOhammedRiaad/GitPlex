import type { OperationRequest } from '../../shared/types';
import { APPLY_PART, partCommand } from '../git/part';
import type { PlanContext } from './context';
import { accept, conflictNotice, countFiles, fitsOneCommand, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

const list = (paths: readonly string[]) => paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${paths.length - 5} more` : '');

/** Copies or reverts only some files of a commit. Git has no command of its own for that. */
export function planPart(request: Extract<OperationRequest, { type: 'pickFiles' }>, { state, target, part }: PlanContext): Planned {
  const { commit, reverse, paths: chosen } = request;
  const verb = reverse ? 'revert' : 'copy';
  if (!state.head.oid) return refuse('Make your first commit before copying from one.');
  if (!target || !part) return refuse('That commit wasn’t found.');
  if (reverse && !target.inHead) return refuse('That commit isn’t part of the current branch.', 'Switch to a branch that contains it first.');
  if (chosen.length === 0) return refuse(`Choose the files to ${verb}.`);
  if (part.unknown.length > 0) return refuse('Some of these files aren’t in this commit.', 'Close this and choose again.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve them first.');
  if (part.paths.length === 0) {
    const [these, one] = [chosen.length === 1 ? 'this file' : 'these files', chosen.length === 1];
    return refuse(reverse ? `The changes in ${these} are already gone.` : `You already have the changes in ${these}.`, one ? 'Choose another one.' : 'Choose others.');
  }
  if (part.nested.length > 0) {
    return refuse(`${list(part.nested)} ${part.nested.length === 1 ? 'is a repository of its own' : 'are repositories of their own'}.`, `Leave ${part.nested.length === 1 ? 'it' : 'them'} out, or ${verb} the whole commit.`);
  }
  if (part.edited.length > 0) return refuse(`You have changes in ${list(part.edited)} that aren’t staged.`, 'Commit or stash them first, or leave those files out.');
  if (request.as === 'commit' && state.staged.length > 0) {
    return refuse('You have staged changes, which would get into the new commit too.', 'Commit, unstage or stash them first, or choose to only change the files.');
  }
  if (part.tooLarge) return refuse('These changes are too large to do this with.', `Choose fewer files, or ${verb} the whole commit.`);
  if (!fitsOneCommand(part.paths)) return refuse('That’s too many files for one command.', `Choose fewer, or ${verb} the whole commit.`);
  if (part.inTheWay.length > 0) {
    return refuse(`You already have ${list(part.inTheWay)}, which Git doesn’t track.`, 'Move or rename it first, or leave it out.');
  }
  if (part.stuck.length > 0) {
    const several = part.stuck.length > 1;
    return refuse(
      `${list(part.stuck)} ${several ? 'are' : 'is'} too different here from what this commit expects, so Git can’t ${verb} the change.`,
      `Leave ${several ? 'them' : 'it'} out, or ${verb} the whole commit and settle the difference there.`,
    );
  }
  const message = request.message.trim();
  // Conflicts have to be settled before there can be a commit.
  const commits = request.as === 'commit' && part.conflicts.length === 0;
  if (request.as === 'commit' && !message) return refuse('Write a commit message first.');
  const subject = shorten(target.subject || '(no message)');
  const count = countFiles(chosen.filter((path) => !part.present.includes(path)));
  const original = `${target.author} <${target.email}>`;
  const { risk, warnings, files } = conflictNotice(part.conflicts);
  return accept({
    title: reverse ? 'Revert some files of a commit' : 'Copy some files of a commit',
    summary: `${reverse ? `Takes back what “${subject}” changed in ${count}` : `Makes the changes from “${subject}” in ${count}`}, and ${commits ? 'saves that as a new commit' : 'stages them, so that you can look at them before you commit'}. ${reverse ? 'The original stays in the history.' : 'The original stays where it is.'}`,
    steps: [
      step(partCommand(commit, target.parents[0], reverse, part.paths), reverse ? 'Reads what the commit changed in these files, the other way around.' : 'Reads what the commit changed in these files.'),
      step(APPLY_PART, 'Takes that, changes your files and stages them. Where a line is different, Git compares with the version from the commit.'),
      ...(commits
        ? [
            step(
              // Copying and reverting whole commits doesn’t run the checks either.
              ['commit', '--quiet', '--no-verify', '--message', message, ...(reverse ? [] : ['--author', original, '--date', new Date(target.date * 1000).toISOString()])],
              reverse ? 'Saves it as a new commit.' : 'Saves it as a new commit, with the author and date of the original.',
            ),
          ]
        : []),
    ],
    risk,
    warnings: [
      ...(part.conflicts.length > 0
        ? [`Expect conflicts in ${countFiles(part.conflicts)}. You’ll choose what to keep.${request.as === 'commit' ? ' Then commit it yourself.' : ''}`]
        : warnings),
      ...(part.present.length > 0
        ? [`${list(part.present)} already ${part.present.length === 1 ? 'is' : 'are'} like that, so nothing happens there.`]
        : []),
    ],
    files: files ?? { heading: 'Files that change', paths: part.paths },
    undo: UNDO_YES,
    confirmLabel: reverse ? 'Revert files' : 'Copy files',
    label: `${reverse ? 'Revert' : 'Copy'} ${count} from “${subject}”`,
    doneMessage: `${reverse ? 'Reverted' : 'Copied'} the changes in ${count}.${commits ? '' : ' They’re staged.'}`,
    input: part.patch,
    seal: part.id,
    state,
  });
}
