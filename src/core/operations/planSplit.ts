import type { ChosenLines, FileChange, OperationRequest } from '../../shared/types';
import { changedLines, selectLines, toText } from '../git/patch';
import { MAX_REBASE, type PlanContext } from './context';
import { UNSTAGE_LINES } from './planLines';
import {
  accept,
  hasTrackedChanges,
  outsideFlag,
  type Planned,
  PUBLISHED_WARNING,
  refuse,
  replacement,
  shorten,
  step,
  touchedPaths,
  UNDO_YES,
  withPaths,
} from './planning';
import { readStack, toRun, toShow, withBranches } from './stacked';

/**
 * Makes two commits out of one. The newer commits get built again on top. No file changes on the way:
 * the second commit ends up exactly like the original, so nothing after it can conflict.
 */
export function planSplit(request: Extract<OperationRequest, { type: 'splitCommit' }>, context: PlanContext): Planned {
  const { state, target, split, range, rewritesPublished } = context;
  if (!target) return refuse('That commit wasn’t found.');
  if (!target.inHead || !split) return refuse('That commit isn’t part of your branch.', 'Switch to its branch first.');
  if (target.parents.length > 1) return refuse('A merge can’t be split.');
  if (range.length > MAX_REBASE) return refuse('That commit is too far back.', `GitPlex can split the latest ${MAX_REBASE}.`);
  if (range.some((commit) => commit.parents.length > 1)) {
    return refuse('There’s a merge after this commit, so it can’t be split.', 'Choose a commit after the merge.');
  }
  if (hasTrackedChanges(state)) return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');
  if (split.files.length === 0) return refuse('This commit doesn’t change any files.');

  const chosen = new Set(request.paths);
  const [first, second] = [
    split.files.filter((file) => chosen.has(file.path)),
    split.files.filter((file) => !chosen.has(file.path)),
  ];
  const single = split.files.length === 1;
  if (chosen.size === 0) return refuse(single ? 'Choose the lines for the first commit.' : 'Choose the files for the first commit.');
  if (first.length < chosen.size) return refuse('Some of these files aren’t in this commit.', 'Close this and choose again.');
  const left: { file: FileChange; patch: string }[] = [];
  const seenLines = new Set<string>();
  for (const choice of request.lines ?? []) {
    if (seenLines.has(choice.path)) return refuse('Each file’s lines can only be chosen once.', 'Close this and choose again.');
    seenLines.add(choice.path);
    const file = first.find(({ path }) => path === choice.path);
    if (!file) return refuse('Some of these lines aren’t in the first commit.', 'Close this and choose again.');
    const rest = linesLeft(choice, context);
    if (!rest.ok) return rest;
    if (rest.patch) left.push({ file, patch: rest.patch });
  }
  if (second.length === 0 && left.length === 0) {
    return refuse(`Leave at least one ${single ? 'line' : 'file or line'} for the second commit.`);
  }
  // A deleted file with only some lines gone is still there after the first commit.
  const still = left.flatMap(({ file }) => (file.kind === 'deleted' ? [file.path] : []));
  const clash = replacement(touchedPaths(first), [...touchedPaths(second), ...still]);
  if (clash) return refuse(`“${clash[0]}” and “${clash[1]}” replace each other.`, 'Keep them in the same commit.');
  const [message, rest] = [request.first.trim(), request.second.trim()];
  if (!message) return refuse('Write a message for the first commit.');
  if (!rest) return refuse('Write a message for the second commit.');

  const subject = shorten(target.subject || '(no message)');
  const paths = touchedPaths(second);
  const parted = left.map(({ file }) => file.path);
  const patch = left.map((part) => part.patch).join('');
  const parent = target.parents[0];
  const order = [target, ...range].map((commit) => commit.oid);
  const stack = readStack(context, new Set(order), request.along);
  const lines = withBranches(
    [target, ...range].map((commit, index) => {
      const action = index === 0 ? 'edit' : 'pick';
      return { run: `${action} ${commit.oid}`, show: `${action} ${commit.oid.slice(0, 7)} ${commit.subject}`, commit: commit.oid };
    }),
    stack.moving,
    order,
  );
  const unchanged = rest === [split.subject, split.body].filter(Boolean).join('\n\n');
  return accept({
    title: 'Split a commit',
    summary: `Makes two commits out of “${subject}”: first one with ${left.length > 0 ? 'what' : 'the files'} you choose, then one with the rest. Your files don’t change.`,
    steps: [
      step(['rebase', '--interactive', parent ?? '--root'], 'Goes back to this commit, following the instructions below.'),
      ...(parent
        ? withPaths(['reset', '--quiet', 'HEAD~1', '--'], paths, 'Takes the other files out of the commit.')
        : withPaths(['rm', '--cached', '--quiet', ...outsideFlag(context), '--'], paths, 'Takes the other files out of the commit.')),
      ...(patch ? [step(UNSTAGE_LINES, 'Takes the lines below out of the commit.')] : []),
      step(['commit', '--amend', '--no-verify', '--message', message], 'Saves the first commit.'),
      ...withPaths(['reset', '--quiet', target.oid, '--'], [...paths, ...parted], patch ? 'Stages everything that’s left.' : 'Stages the other files.'),
      step(
        ['commit', '--no-verify', `--reuse-message=${target.oid}`],
        'Saves the second commit, with the author and date of the original.',
      ),
      // Changing what’s staged can lose the mark of files that a sparse checkout keeps off disk.
      ...(state.sparse ? [step(['read-tree', '-m', '-u', 'HEAD'], 'Keeps only your chosen folders on disk.')] : []),
      ...(unchanged ? [] : [step(['commit', '--amend', '--no-verify', '--message', rest], 'Gives it your message.')]),
      step(
        ['rebase', '--continue'],
        range.length > 0 ? 'Builds the newer commits again on top.' : 'Finishes. There are no newer commits.',
      ),
    ],
    todo: toShow(lines),
    stacked: stack.stacked,
    ...(patch
      ? { patch: toText(patch), patchHeading: 'Lines for the second commit', input: Buffer.from(patch, 'latin1') }
      : {}),
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...stack.warnings,
    ],
    undo: UNDO_YES,
    confirmLabel: 'Split commit',
    label: `Split “${subject}”`,
    doneMessage: `Split “${subject}” into two commits.`,
    script: { todo: toRun(lines), messages: {} },
    // Nobody should end up in the middle of a rebase that they didn’t ask for.
    // Files that are out of the commit for a moment count as new, and Git doesn’t abort over new files.
    rollback: [
      ['reset', '--quiet', target.oid],
      ['rebase', '--abort'],
    ],
    state,
  });
}

/** The changes in a file that don’t go in the first commit, as a patch to take back. Empty when all of them do. */
function linesLeft(
  { path, diff, lines }: ChosenLines,
  { splitLines }: PlanContext,
): { ok: true; patch: string } | Extract<Planned, { ok: false }> {
  const result = splitLines.get(path);
  if (!result?.ok) return { ok: false, problem: result?.reason ?? 'Some of these files aren’t in this commit.' };
  const { patch } = result;
  if (patch.id !== diff) {
    return { ok: false, problem: `The lines of “${path}” look different now.`, suggestion: 'Close this and choose them again.' };
  }
  const chosen = new Set(lines);
  const all = changedLines(patch);
  const rest = all.filter((index) => !chosen.has(index));
  if (rest.length === all.length) return { ok: false, problem: `Choose at least one line of “${path}”.` };
  return { ok: true, patch: rest.length === 0 ? '' : selectLines(patch, new Set(rest), 'reverse') };
}
