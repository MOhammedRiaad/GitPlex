import type { OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, countCommits, countFiles, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** Adds the commits or changes that someone sent as a file. */
export function planApplyPatch({ as }: Extract<OperationRequest, { type: 'applyPatch' }>, { state, patch }: PlanContext): Planned {
  if (!patch || patch.problem === 'missing') return refuse('That file doesn’t exist anymore.', 'Choose the patch again.');
  const { name, file, commits, paths, fits, fitsTogether, keepBreaks } = patch;
  if (patch.problem === 'too-large') return refuse(`“${name}” is too large to be a patch.`);
  if (patch.problem === 'not-a-patch') return refuse(`“${name}” isn’t a patch that Git can read.`, 'Choose a file that ends with .patch or .diff.');
  if (patch.busy) return refuse('Another patch is being applied, probably in a terminal.', 'Finish it there with “git am --continue”, or stop it with “git am --abort”.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve them first.');
  if (!state.head.oid) return refuse('Make your first commit before applying a patch.');
  const files = { heading: 'Files it changes', paths };
  if (as === 'changes') {
    const edited = state.unstaged.filter((change) => change.kind !== 'untracked' && paths.includes(change.path)).map((change) => change.path);
    if (edited.length > 0) return refuse(`The patch changes ${edited.join(', ')}, which you edited too.`, 'Commit, stage or stash your edits first.');
    if (fits && !fitsTogether) {
      return refuse('The commits in this patch build on each other, so Git can’t add them as one change.', 'Add them as commits. You can combine them in the graph afterwards.');
    }
    return accept({
      title: 'Apply a patch',
      summary: `Makes the changes from “${name}” in ${countFiles(paths)} and stages them, so that you can look at them before you commit.`,
      steps: [step(['apply', '--3way', file], 'Changes the files and stages them. Where a line is different, Git compares with the version the patch was made for.')],
      risk: fits ? 'safe' : 'caution',
      warnings: fits ? [] : ['Your files are different from what the patch expects. You may have to settle conflicts, or Git may refuse it.'],
      files,
      undo: UNDO_YES,
      confirmLabel: 'Apply patch',
      label: `Apply ${shorten(name)}`,
      doneMessage: `Applied “${name}”. The changes are staged.`,
      seal: patch.id,
      state,
    });
  }
  if (commits.length === 0) return refuse('This patch only has changes, and no commits.', 'Add it as changes instead.');
  if (state.staged.length > 0) return refuse('You have staged changes.', 'Commit, unstage or stash them first, so that they don’t get mixed with the patch.');
  const named = commits.slice(0, 3).map((subject) => `“${shorten(subject || '(no message)')}”`).join(', ');
  const more = commits.length > 3 ? ` and ${commits.length - 3} more` : '';
  return accept({
    title: 'Add commits from a patch',
    summary: `Adds ${countCommits(commits.length)} from “${name}” to ${state.head.branch ? `“${state.head.branch}”` : 'the current commit'}, with ${commits.length === 1 ? 'its message and author' : 'their messages and authors'}: ${named}${more}.`,
    steps: [
      step(
        // Without the second one, Git also drops a prefix such as [api] from messages.
        ['am', '--3way', '--keep-non-patch', ...(keepBreaks ? ['--keep-cr'] : []), file],
        'Makes a commit from each part of the file.',
      ),
    ],
    // Nobody should end up in the middle of something that the rest of the interface can’t finish.
    rollback: [['am', '--abort']],
    risk: fits ? 'safe' : 'caution',
    warnings: fits ? [] : ['Your files are different from what the patch expects. If it doesn’t fit, nothing changes.'],
    files,
    undo: UNDO_YES,
    confirmLabel: 'Add commits',
    label: `Add ${countCommits(commits.length)} from ${shorten(name)}`,
    doneMessage: `Added ${countCommits(commits.length)} from “${name}”.`,
    seal: patch.id,
    state,
  });
}
