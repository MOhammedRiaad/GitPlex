import type { PlanContext } from './context';
import { MAX_REBASE } from './context';
import { accept, countFiles, type Planned, PUBLISHED_WARNING, refuse, shorten, step, touchedPaths, UNDO_YES } from './planning';
import { readStack, toRun, toShow, withBranches } from './stacked';

/** Adds staged changes to a commit that’s already there, which Git calls a fixup. */
export function planAddToCommit({ commit, along }: { commit: string; along?: boolean }, context: PlanContext): Planned {
  const { state, target, range, rewritesPublished } = context;
  if (state.staged.length === 0) return refuse('Nothing is staged.', 'Stage the changes that belong in the older commit first.');
  if (commit === '') return refuse('Choose the commit these changes belong to.');
  if (!target || !state.head.oid) return refuse('That commit wasn’t found.');
  if (!target.inHead) return refuse('That commit isn’t part of the current branch.', 'Switch to its branch first.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve them first.');
  const isHead = target.oid === state.head.oid;
  if (!isHead && [target, ...range].some(({ parents }) => parents.length > 1)) {
    return refuse('There’s a merge between that commit and now, which Git can’t build again this way.', 'Choose a commit after the merge, or make a new one.');
  }
  if (range.length > MAX_REBASE) return refuse('That commit is too far back.', 'Make a new commit for these changes.');
  const subject = shorten(target.subject || '(no message)');
  const isEdited = state.unstaged.some((file) => file.kind !== 'untracked');
  const parent = target.parents[0];
  const order = [target, ...range].map((item) => item.oid);
  // Amending only replaces the newest commit, and leaves other branches where they are.
  const stack = readStack(context, new Set(order), along && !isHead);
  const lines = withBranches(
    [
      { run: `pick ${target.oid}`, show: `pick ${target.oid.slice(0, 7)} ${target.subject}`, commit: target.oid },
      { run: 'fixup HEAD', show: 'fixup (the staged changes)' },
      ...range.map((item) => ({ run: `pick ${item.oid}`, show: `pick ${item.oid.slice(0, 7)} ${item.subject}`, commit: item.oid })),
    ],
    stack.moving,
    order,
  );
  return accept({
    title: 'Add changes to a commit',
    summary: isHead
      ? `Adds what you staged to “${subject}”, your latest commit. Its message stays.`
      : `Adds what you staged to “${subject}”, and builds the newer commits again on top. Messages and files stay as they are.`,
    steps: isHead
      ? [step(['commit', '--amend', '--no-edit'], 'Replaces your latest commit with one that has these changes too.')]
      : [
          step(['commit', `--fixup=${target.oid}`], 'Saves the staged changes as a commit for a moment.'),
          step(
            ['rebase', '--interactive', ...(isEdited ? ['--autostash'] : []), parent ?? '--root'],
            `Combines it with the older commit, following the instructions below.${isEdited ? ' Your other changes wait in a stash until then.' : ''}`,
          ),
        ],
    ...(isHead
      ? {}
      : {
          todo: toShow(lines),
          stacked: stack.stacked,
          script: { todo: toRun(lines), messages: {} },
          // Nobody should end up in the middle of a rebase that they didn’t ask for.
          rollback: [['rebase', '--abort']],
          returnTo: state.head.oid,
        }),
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...stack.warnings,
    ],
    files: { heading: 'Changes to add', paths: touchedPaths(state.staged) },
    undo: UNDO_YES,
    confirmLabel: 'Add to commit',
    label: `Add ${countFiles(state.staged)} to “${subject}”`,
    doneMessage: `Added your changes to “${subject}”.`,
    state,
  });
}
