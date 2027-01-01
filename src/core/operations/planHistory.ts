import type { ConflictKind, FileChange, OperationRequest, RebaseItem } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import { isObjectId } from '../git/repository';
import type { PlanContext } from './context';
import {
  accept,
  conflictNotice,
  countCommits,
  countFiles,
  hasTrackedChanges,
  type Planned,
  PUBLISHED_WARNING,
  refuse,
  shorten,
  step,
  UNDO_YES,
  outsideFlag,
  withPaths,
} from './planning';
import { firstRewritten, keepSameMessages } from './rebaseRange';
import { readStack, toRun, toShow, withBranches } from './stacked';

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

/** Plans for copying and rewriting commits, conflicts, and recovery. */

// Copying a commit

export function planCherryPick(commit: string, { state, target, pick }: PlanContext): Planned {
  if (!isObjectId(commit) || !target) return refuse('That commit wasn’t found.');
  if (!state.head.oid) return refuse('Make your first commit before copying one.');
  const into = state.head.branch ? `“${state.head.branch}”` : 'the current commit';
  if (target.inHead) return refuse(`${into} already has that commit.`);
  if (pick?.changesNothing) return refuse(`${into} already has the changes from that commit.`);
  const isMerge = target.parents.length > 1;
  const subject = shorten(target.subject);
  return accept({
    title: 'Copy a commit',
    summary: `Adds a copy of “${subject}” to ${into}. The original stays where it is. Git calls this a cherry-pick.`,
    steps: [
      step(
        ['cherry-pick', ...(isMerge ? ['--mainline', '1'] : []), commit],
        isMerge ? 'Applies everything the merge brought in as one commit.' : 'Applies the same change as a new commit.',
      ),
    ],
    ...conflictNotice(pick?.conflicts ?? null),
    undo: UNDO_YES,
    confirmLabel: 'Copy commit',
    label: `Copy “${subject}”`,
    doneMessage: `Copied “${subject}”.`,
    state,
  });
}

// Rewriting history

export function planRebase(request: Request<'rebase'>, context: PlanContext): Planned {
  const { state, range, rewritesPublished } = context;
  const items = keepSameMessages(request.items, context.sameMessages);
  const commits = new Map(range.map((commit) => [commit.oid, commit]));
  const stale = refuse('The history changed since you opened this.', 'Close it and start again.');
  if (request.base !== null && !isObjectId(request.base)) return stale;
  if (!state.head.oid || items.length !== range.length) return stale;
  if (new Set(items.map((item) => item.commit)).size !== range.length) return stale;
  if (items.some((item) => !commits.has(item.commit))) return stale;
  if (range.some((commit) => commit.parents.length > 1)) {
    return refuse('These commits include a merge, which can’t be edited this way.', 'Choose a commit after the merge.');
  }
  const rewrittenFrom = firstRewritten(items, range);
  if (rewrittenFrom === -1) {
    return refuse('Nothing to change yet.', 'Move, change, combine, rename or remove a commit.');
  }
  const subject = (oid: string) => shorten(commits.get(oid)!.subject || '(no message)');
  const first = items.find((item) => item.action !== 'drop');
  if (!first) return refuse('Keep at least one commit.');
  if (first.action === 'squash' || first.action === 'fixup') {
    return refuse(`“${subject(first.commit)}” has no older commit to combine with.`);
  }
  const unnamed = items.find((item) => item.action === 'reword' && !item.message?.trim());
  if (unnamed) return refuse(`Write a new message for “${subject(unnamed.commit)}”.`);
  // Last, so that nothing is put aside for a plan that gets refused for another reason.
  if (hasTrackedChanges(state)) {
    // While it waits at a commit, the changes would still be put aside, or be mixed with what’s changed there.
    if (items.some((item) => item.action === 'edit')) {
      return refuse('You have changes that aren’t committed.', 'Commit or stash them first. They’d get mixed up with the commit you stop at.');
    }
    // Without these facts the changes can’t be put aside, for example those in a submodule.
    if (!context.along) return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');
  }

  const count = (...actions: RebaseItem['action'][]) => items.filter((item) => actions.includes(item.action)).length;
  const [stops, renamed, combined, dropped] = [count('edit'), count('reword'), count('squash', 'fixup'), count('drop')];
  const kept = items.filter((item) => item.action !== 'drop').map((item) => item.commit);
  const moved = kept.join() !== range.map((commit) => commit.oid).filter((oid) => kept.includes(oid)).join();
  const effects = [
    stops > 0 && `stops at ${countCommits(stops)} so that you can change ${stops === 1 ? 'it' : 'them'}`,
    renamed > 0 && `gives ${countCommits(renamed)} a new message`,
    combined > 0 && `combines ${countCommits(combined)} with an older one`,
    dropped > 0 && `removes ${countCommits(dropped)}`,
    moved && 'changes the order',
  ].filter((effect): effect is string => effect !== false);
  const removed = items.filter((item) => item.action === 'drop').map((item) => commits.get(item.commit)!);
  const stack = readStack(context, new Set(range.slice(rewrittenFrom).map((commit) => commit.oid)), request.along);
  // Older ones stay as they are, so Git doesn’t need to hear about them. It does need one to keep, or it finds nothing to do.
  const from = rewrittenFrom > 0 && items.slice(rewrittenFrom).every((item) => item.action === 'drop') ? rewrittenFrom - 1 : rewrittenFrom;
  const base = from > 0 ? range[from - 1]!.oid : request.base;
  const lines = withBranches(
    items.slice(from).map(({ action, commit }) => ({
      run: `${action} ${commit}`,
      show: `${action} ${commit.slice(0, 7)} ${commits.get(commit)!.subject}`,
      commit,
      joins: action === 'squash' || action === 'fixup',
      drops: action === 'drop',
    })),
    stack.moving,
    range.slice(from).map((commit) => commit.oid),
  );
  return accept({
    title: 'Edit commits',
    summary: `Rewrites your latest commits: ${joinWords(effects)}. If changes overlap, Git stops and asks you.`,
    steps: [
      step(
        [
          'rebase',
          '--interactive',
          // Otherwise Git stops at a commit whose changes are already there.
          ...(versionAtLeast(context.gitVersion, 2, 26) ? ['--empty=drop'] : []),
          base ?? '--root',
        ],
        'Builds the commits again, following the instructions below.',
      ),
    ],
    todo: toShow(lines),
    stacked: stack.stacked,
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...stack.warnings,
    ],
    ...(removed.length > 0 ? { commits: { heading: 'Commits to remove', items: removed, total: removed.length } } : {}),
    undo: UNDO_YES,
    confirmLabel: stops > 0 ? 'Start' : 'Rewrite commits',
    label: `Edit ${countCommits(items.length - rewrittenFrom)}`,
    doneMessage: 'Rewrote your commits.',
    script: {
      todo: toRun(lines),
      messages: Object.fromEntries(
        items.filter((item) => item.action === 'reword').map((item) => [item.commit, item.message!]),
      ),
    },
    state,
  });
}

function joinWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

// Conflicts

const MISSING: Record<'ours' | 'theirs', ReadonlySet<ConflictKind>> = {
  ours: new Set(['deleted-here', 'added-there', 'both-deleted']),
  theirs: new Set(['deleted-there', 'added-here', 'both-deleted']),
};

export function planResolve(request: Request<'resolve'>, context: PlanContext): Planned {
  const { state, markers } = context;
  const requested = new Set(request.paths);
  const files = state.conflicted.filter((file) => requested.has(file.path));
  if (files.length === 0) return refuse('Those files have no conflicts anymore.');
  const isMissing = (file: FileChange) => MISSING[request.side].has(file.conflict ?? 'both-changed');
  const kept = files.filter((file) => !isMissing(file)).map((file) => file.path);
  const deleted = files.filter(isMissing).map((file) => file.path);
  // Without markers, someone already worked on the file.
  const edited = files.filter((file) => file.conflict === 'both-changed' && !markers.includes(file.path));
  const side = shorten(state.sides?.[request.side] ?? (request.side === 'ours' ? 'your version' : 'the other version'), 40);
  return accept({
    title: 'Resolve a conflict',
    summary:
      kept.length === 0
        ? `Deletes ${countFiles(deleted)}, as in ${side}.`
        : `Uses the version from ${side} for ${countFiles(files)}, and drops the other side’s changes to ${files.length === 1 ? 'it' : 'them'}.`,
    steps: [
      ...withPaths(['checkout', `--${request.side}`, '--'], kept, 'Takes one side’s version of the files.'),
      ...withPaths(['add', ...outsideFlag(context), '--'], kept, 'Marks them as resolved.'),
      ...withPaths(['rm', '--quiet', '--force', ...outsideFlag(context), '--'], deleted, 'Deletes the files, because that side doesn’t have them.'),
    ],
    risk: edited.length > 0 ? 'caution' : 'safe',
    warnings:
      edited.length > 0 ? [`This replaces what you already did in ${edited.map((file) => file.path).join(', ')}.`] : [],
    files: { heading: 'Files to resolve', paths: files.map((file) => file.path) },
    undo: {
      available: false,
      note: state.inProgress
        ? `Changed your mind? Abort the ${state.inProgress} to start over, or bring the file back from Recover.`
        : 'Changed your mind? Bring the file back from Recover.',
    },
    confirmLabel: 'Use this version',
    label: `Resolve ${countFiles(files)}`,
    doneMessage: `Resolved ${countFiles(files)}.`,
    state,
  });
}

export function planSkip({ state }: PlanContext): Planned {
  const kind = state.inProgress;
  if (!kind) return refuse('There’s nothing to skip.');
  if (kind === 'merge') return refuse('A merge can’t skip a commit.', 'Resolve the conflicts, or abort the merge.');
  if (state.editing) {
    return refuse('This commit is already in place, so there’s nothing to skip.', 'Continue without changes, or abort the rebase.');
  }
  const commit = shorten(state.sides?.theirs ?? 'this commit');
  return accept({
    title: 'Skip this commit',
    summary: `Leaves out ${commit} and carries on. Its changes won’t be in the result.`,
    steps: [step([kind, '--skip'], 'Drops the commit that has conflicts and continues with the next one.')],
    risk: 'caution',
    undo: kind === 'rebase' ? UNDO_YES : { available: false, note: `To try again, start the ${kind} again.` },
    confirmLabel: 'Skip commit',
    label: `Skip ${commit}`,
    doneMessage: 'Skipped the commit.',
    state,
  });
}

// Recovery

export function planRestoreFiles(request: Request<'restoreFiles'>, { state, recovery }: PlanContext): Planned {
  if (!recovery) return refuse('That entry no longer exists.', 'GitPlex keeps the last 50 actions.');
  const available = new Set(recovery.files.map((file) => file.path));
  const paths = request.paths.filter((path) => available.has(path));
  if (paths.length === 0) return refuse('There’s no earlier version of that file here.');
  return accept({
    title: 'Bring back files',
    summary: `Puts back ${countFiles(paths)} as ${paths.length === 1 ? 'it was' : 'they were'} before this action: ${recovery.label}. Your branches and commits stay the same.`,
    steps: withPaths(
      ['restore', `--source=${recovery.tree}`, '--worktree', '--'],
      paths,
      'Copies the saved versions into your files.',
    ),
    risk: 'caution',
    warnings: ['This replaces the current version of these files.'],
    files: { heading: 'Files to bring back', paths },
    undo: UNDO_YES,
    confirmLabel: 'Bring back',
    label: `Bring back ${countFiles(paths)}`,
    doneMessage: `Brought back ${countFiles(paths)}.`,
    state,
  });
}
