import type { OperationRequest } from '../../shared/types';
import { MAX_REBASE, type PlanContext } from './context';
import {
  accept,
  leftBehind,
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

/**
 * Makes two commits out of one. The newer commits get built again on top. No file changes on the way:
 * the second commit ends up exactly like the original, so nothing after it can conflict.
 */
export function planSplit(request: Extract<OperationRequest, { type: 'splitCommit' }>, context: PlanContext): Planned {
  const { state, target, split, range, rewritesPublished } = context;
  if (!target) return refuse('That commit wasn’t found.');
  if (!target.inHead || !split) return refuse('That commit isn’t part of your branch.', 'Switch to its branch first.');
  if (target.parents.length > 1) return refuse('A merge can’t be split.');
  if (range.length > MAX_REBASE) return refuse('That commit is too far back.', `Git UI can split the latest ${MAX_REBASE}.`);
  if (range.some((commit) => commit.parents.length > 1)) {
    return refuse('There’s a merge after this commit, so it can’t be split.', 'Choose a commit after the merge.');
  }
  if (hasTrackedChanges(state)) return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');
  if (split.files.length < 2) {
    return refuse(
      'This commit only changes one file.',
      target.oid === state.head.oid ? 'Take it back instead, then commit the lines you want one after the other.' : undefined,
    );
  }

  const chosen = new Set(request.paths);
  const [first, second] = [
    split.files.filter((file) => chosen.has(file.path)),
    split.files.filter((file) => !chosen.has(file.path)),
  ];
  if (chosen.size === 0) return refuse('Choose the files for the first commit.');
  if (first.length < chosen.size) return refuse('Some of these files aren’t in this commit.', 'Close this and choose again.');
  if (second.length === 0) return refuse('Leave at least one file for the second commit.');
  const clash = replacement(touchedPaths(first), touchedPaths(second));
  if (clash) return refuse(`“${clash[0]}” and “${clash[1]}” replace each other.`, 'Keep them in the same commit.');
  const [message, rest] = [request.first.trim(), request.second.trim()];
  if (!message) return refuse('Write a message for the first commit.');
  if (!rest) return refuse('Write a message for the second commit.');

  const subject = shorten(target.subject || '(no message)');
  const paths = touchedPaths(second);
  const parent = target.parents[0];
  const unchanged = rest === [split.subject, split.body].filter(Boolean).join('\n\n');
  return accept({
    title: 'Split a commit',
    summary: `Makes two commits out of “${subject}”: first one with the files you choose, then one with the rest. Your files don’t change.`,
    steps: [
      step(['rebase', '--interactive', parent ?? '--root'], 'Goes back to this commit, following the instructions below.'),
      ...(parent
        ? withPaths(['reset', '--quiet', 'HEAD~1', '--'], paths, 'Takes the other files out of the commit.')
        : withPaths(['rm', '--cached', '--quiet', ...outsideFlag(context), '--'], paths, 'Takes the other files out of the commit.')),
      step(['commit', '--amend', '--no-verify', '--message', message], 'Saves the first commit.'),
      ...withPaths(['reset', '--quiet', target.oid, '--'], paths, 'Stages the other files.'),
      step(
        ['commit', '--no-verify', `--reuse-message=${target.oid}`],
        'Saves the second commit, with the author and date of the original.',
      ),
      ...(unchanged ? [] : [step(['commit', '--amend', '--no-verify', '--message', rest], 'Gives it your message.')]),
      step(
        ['rebase', '--continue'],
        range.length > 0 ? 'Builds the newer commits again on top.' : 'Finishes. There are no newer commits.',
      ),
    ],
    todo: [
      `edit ${target.oid.slice(0, 7)} ${target.subject}`,
      ...range.map((commit) => `pick ${commit.oid.slice(0, 7)} ${commit.subject}`),
    ],
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...leftBehind(state, new Set([target, ...range].map((commit) => commit.oid))),
    ],
    undo: UNDO_YES,
    confirmLabel: 'Split commit',
    label: `Split “${subject}”`,
    doneMessage: `Split “${subject}” into two commits.`,
    script: { todo: [`edit ${target.oid}`, ...range.map((commit) => `pick ${commit.oid}`)], messages: {} },
    // Nobody should end up in the middle of a rebase that they didn’t ask for.
    // Files that are out of the commit for a moment count as new, and Git doesn’t abort over new files.
    rollback: [
      ['reset', '--quiet', target.oid],
      ['rebase', '--abort'],
    ],
    state,
  });
}
