import type { ConflictKind, FileChange, OperationRequest, RebaseItem, RepoState } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import { isObjectId } from '../git/repository';
import type { PlanContext } from './context';
import {
  accept,
  conflictNotice,
  countCommits,
  countFiles,
  type Planned,
  PUBLISHED_WARNING,
  refuse,
  shorten,
  step,
  UNDO_YES,
  outsideFlag,
  withPaths,
} from './planning';
import { firstRewritten } from './rebaseRange';

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

/** Plans for stashes, copying and rewriting commits, conflicts, and recovery. */

// Stashes

export function planStash(request: Request<'stash'>, { state, unrecoverable }: PlanContext): Planned {
  if (!state.head.oid) return refuse('Make your first commit before stashing.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  const isNew = (file: FileChange) => file.kind === 'untracked';
  const tracked = [...state.staged, ...state.unstaged.filter((file) => !isNew(file))];
  // A trailing slash marks a repository inside this one, which Git leaves out.
  const created = state.unstaged.filter((file) => isNew(file) && !file.path.endsWith('/'));
  if (tracked.length === 0 && (!request.untracked || created.length === 0)) {
    return created.length > 0
      ? refuse('All your changes are in new files.', 'Include new files to stash them.')
      : refuse('There are no changes to stash.');
  }
  const name = request.message.trim();
  const paths = [...new Set([...tracked, ...(request.untracked ? created : [])].map((file) => file.path))];
  const large = request.untracked ? unrecoverable.filter((path) => !path.endsWith('/')) : [];
  return accept({
    title: 'Stash your changes',
    summary: 'Puts your changes aside, so your files match the last commit. Bring them back whenever you’re ready.',
    steps: [
      step(
        ['stash', 'push', ...(request.untracked ? ['--include-untracked'] : []), ...(name ? ['--message', name] : [])],
        'Saves the changes in the stash and takes them out of your files.',
      ),
    ],
    risk: 'safe',
    warnings:
      !request.untracked && created.length > 0 ? [`${countFiles(created)} Git isn’t tracking yet will stay where they are.`] : [],
    files: { heading: 'Changes to put aside', paths },
    undo:
      large.length > 0
        ? { available: false, note: `${large.join(', ')} is too large for undo. Bring the stash back instead.` }
        : UNDO_YES,
    confirmLabel: 'Stash changes',
    label: name ? `Stash “${shorten(name)}”` : `Stash ${countFiles(paths)}`,
    doneMessage: 'Your changes are in the stash.',
    state,
  });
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
  const { items } = request;
  const commits = new Map(range.map((commit) => [commit.oid, commit]));
  const stale = refuse('The history changed since you opened this.', 'Close it and start again.');
  if (!state.head.oid || items.length !== range.length) return stale;
  if (new Set(items.map((item) => item.commit)).size !== range.length) return stale;
  if (items.some((item) => !commits.has(item.commit))) return stale;
  if (range.some((commit) => commit.parents.length > 1)) {
    return refuse('These commits include a merge, which can’t be edited this way.', 'Choose a commit after the merge.');
  }
  if ([...state.staged, ...state.unstaged, ...state.conflicted].some((file) => file.kind !== 'untracked')) {
    return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');
  }
  if (firstRewritten(items, range) === -1) {
    return refuse('Nothing to change yet.', 'Move, combine, rename or remove a commit.');
  }
  const subject = (oid: string) => shorten(commits.get(oid)!.subject || '(no message)');
  const first = items.find((item) => item.action !== 'drop');
  if (!first) return refuse('Keep at least one commit.');
  if (first.action === 'squash' || first.action === 'fixup') {
    return refuse(`“${subject(first.commit)}” has no older commit to combine with.`);
  }
  const unnamed = items.find((item) => item.action === 'reword' && !item.message?.trim());
  if (unnamed) return refuse(`Write a new message for “${subject(unnamed.commit)}”.`);

  const count = (...actions: RebaseItem['action'][]) => items.filter((item) => actions.includes(item.action)).length;
  const [renamed, combined, dropped] = [count('reword'), count('squash', 'fixup'), count('drop')];
  const kept = items.filter((item) => item.action !== 'drop').map((item) => item.commit);
  const moved = kept.join() !== range.map((commit) => commit.oid).filter((oid) => kept.includes(oid)).join();
  const effects = [
    renamed > 0 && `gives ${countCommits(renamed)} a new message`,
    combined > 0 && `combines ${countCommits(combined)} with an older one`,
    dropped > 0 && `removes ${countCommits(dropped)}`,
    moved && 'changes the order',
  ].filter((effect): effect is string => effect !== false);
  const removed = items.filter((item) => item.action === 'drop').map((item) => commits.get(item.commit)!);
  const left = state.refs.filter(
    (ref) => ref.kind === 'local' && ref.name !== state.head.branch && commits.has(ref.oid),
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
          request.base ?? '--root',
        ],
        'Builds the commits again, following the instructions below.',
      ),
    ],
    todo: items.map((item) => `${item.action} ${item.commit.slice(0, 7)} ${commits.get(item.commit)!.subject}`),
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...left.map((ref) => `“${ref.name}” keeps the old commits.`),
    ],
    ...(removed.length > 0 ? { commits: { heading: 'Commits to remove', items: removed, total: removed.length } } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Rewrite commits',
    label: `Edit ${countCommits(items.length)}`,
    doneMessage: 'Rewrote your commits.',
    script: {
      todo: items.map((item) => `${item.action} ${item.commit}`),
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
  if (!recovery) return refuse('That entry no longer exists.', 'Git UI keeps the last 50 actions.');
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
