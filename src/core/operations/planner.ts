import { branchNameConflict, branchNameProblem } from '../../shared/branchName';
import { identityProblem, withCoAuthors } from '../../shared/people';
import type { InProgressKind, MergeStrategy, OperationPlan, OperationRequest, Person, PullStrategy, Ref, RepoState, StoppedCommit } from '../../shared/types';
import { isObjectId } from '../git/repository';
import { findMergeable, findRef, findStart, type PlanContext } from './context';
import { blockedByBisect, planBisectMark, planBisectReset, planBisectRun, planBisectStart } from './planBisect';
import { planShowAllFolders, planShowFolders } from './planFolders';
import { planDeleteIgnored, planOptimize, planSetIdentity, planSetPreference } from './planCare';
import { planAddHook, planToggleHook } from './planHooks';
import { planDownloadLargeFiles, planTrackLargeFiles, planUntrackLargeFiles } from './planLargeFiles';
import { planLines } from './planLines';
import { planMoveBranch } from './planMoveBranch';
import { planForgetAllSolutions, planForgetSolution } from './planMemory';
import { planGetNotes, planPushNotes, planSetNote } from './planNotes';
import { planAddRemote, planDeleteRemoteBranch, planEditRemote, planRemoveRemote } from './planRemotes';
import { planStartSigning, planStopSigning } from './planSigning';
import { planAddSubmodule, planRemoveSubmodule, planUpdateSubmodules } from './planSubmodules';
import { blockedByCutOff } from './cutOff';
import { mindFilesInTheWay } from './filesInTheWay';
import { planAddToCommit } from './planAddToCommit';
import { planChangeAuthor } from './planAuthor';
import { planDeleteBranches, planSetUpstream, planUpdateBranch } from './planBranches';
import { planCombine } from './planCombine';
import { planCopyCommits } from './planCopyCommits';
import { planRemoveFromHistory } from './planPastFile';
import { planKeepToYourself } from './planKept';
import { planGetPullRequest } from './planPullRequest';
import { takeAlong } from './takeAlong';
import { planRevertCommits } from './planRevertCommits';
import { planUpdateFork } from './planFork';
import { planSpreadChanges } from './planSpread';
import { planFullHistory } from './planFullHistory';
import { planGoBack } from './planGoBack';
import { planIgnore } from './planIgnore';
import { planFixLineEndings } from './planLineEndings';
import { planRenameFile, planSetRunnable } from './planNames';
import { planMoveCommits } from './planMoveCommits';
import { planPart } from './planPart';
import { planApplyPatch } from './planPatch';
import { planPlaces } from './planPlaces';
import { planSkipInBlame } from './planSkip';
import { planTakeVersion } from './planVersion';
import { planCreateTag, planDeleteTag, planPushAllTags, planPushTag, planRenameTag } from './planTags';
import { openElsewhere, planAddWorktree, planRemoveWorktree } from './planWorktrees';
import {
  planCherryPick,
  planRebase,
  planResolve,
  planRestoreFiles,
  planSkip,
} from './planHistory';
import { planSplit } from './planSplit';
import { readStack } from './stacked';
import { planApplyStash, planBranchFromStash, planDropStash, planStash, planTakeStashed } from './planStash';
import {
  accept,
  carriesChanges,
  conflictNotice,
  countCommits,
  hasTrackedChanges,
  countFiles,
  defaultRemote,
  localNames,
  NO_REMOTE,
  orphanNotice,
  outsideFlag,
  type Planned,
  PUBLISHED_WARNING,
  refArgument,
  refuse,
  shorten,
  splitRemoteBranch,
  startArgument,
  step,
  UNDO_NOT_NEEDED,
  UNDO_YES,
  withPaths,
} from './planning';

/** Undo and redo depend on restore points, so the undo service plans them. */
export type PlannableRequest = Exclude<OperationRequest, { type: 'undo' | 'redo' }>;

/** Decides what an action will do, or why it can’t be done. Doesn’t touch the repository. */
export function planOperation(request: PlannableRequest, context: PlanContext): Planned {
  if (context.state.damaged) {
    return refuse('The current branch has lost its place in the history, so nothing can build on it.', 'Check the project for damage first, in the sidebar or under Project setup.');
  }
  const blocked = blockedByProgress(request, context.state) ?? blockedByBisect(request, context) ?? blockedByCutOff(request, context);
  if (blocked) return blocked;
  return takeAlong(request, mindFilesInTheWay(planRequest(request, context), context, context.state), context);
}

function planRequest(request: PlannableRequest, context: PlanContext): Planned {
  switch (request.type) {
    case 'stage':
      return planStage(request.paths, context);
    case 'unstage':
      return planUnstage(request.paths, context);
    case 'discard':
      return planDiscard(request.paths, context);
    case 'stageLines':
    case 'unstageLines':
    case 'discardLines':
      return planLines(request, context);
    case 'commit':
      return planCommit(request, context);
    case 'uncommit':
      return planUncommit(context);
    case 'createBranch':
      return planCreateBranch(request, context);
    case 'switchBranch':
      return planSwitch(request.branch, context);
    case 'trackBranch':
      return planTrack(request.remoteBranch, context);
    case 'checkoutCommit':
      return planCheckoutCommit(request.commit, context);
    case 'renameBranch':
      return planRename(request.from, request.to, context);
    case 'deleteBranch':
      return planDelete(request.branch, context);
    case 'deleteBranches':
      return planDeleteBranches(request, context);
    case 'updateBranch':
      return planUpdateBranch(request, context);
    case 'updateFork':
      return planUpdateFork(request, context);
    case 'setUpstream':
      return planSetUpstream(request, context);
    case 'merge':
      return planMerge(request, context);
    case 'moveBranch':
      return planMoveBranch(request, context);
    case 'revert':
      return planRevert(request.commit, context);
    case 'revertCommits':
      return planRevertCommits(request, context);
    case 'removeFromHistory':
      return planRemoveFromHistory(request, context);
    case 'fixLineEndings':
      return planFixLineEndings(context);
    case 'renameFile':
      return planRenameFile(request, context);
    case 'setRunnable':
      return planSetRunnable(request, context);
    case 'keepToYourself':
      return planKeepToYourself(request, context);
    case 'getPullRequest':
      return planGetPullRequest(request, context);
    case 'bisectRun':
      return planBisectRun(request, context);
    case 'goBack':
      return planGoBack(request, context);
    case 'combineCommits':
      return planCombine(request, context);
    case 'cherryPick':
      return planCherryPick(request.commit, context);
    case 'pickFiles':
      return planPart(request, context);
    case 'copyCommits':
      return planCopyCommits(request, context);
    case 'changeAuthor':
      return planChangeAuthor(request, context);
    case 'rebase':
      return planRebase(request, context);
    case 'splitCommit':
      return planSplit(request, context);
    case 'spreadChanges':
      return planSpreadChanges(request, context);
    case 'addToCommit':
      return planAddToCommit(request, context);
    case 'moveCommits':
      return planMoveCommits(request, context);
    case 'applyPatch':
      return planApplyPatch(request, context);
    case 'ignore':
      return planIgnore(request, context);
    case 'skipInBlame':
      return planSkipInBlame(request, context);
    case 'takeVersion':
      return planTakeVersion(request, context);
    case 'stash':
      return planStash(request, context);
    case 'applyStash':
      return planApplyStash(request, context);
    case 'dropStash':
      return planDropStash(request, context);
    case 'takeStashed':
      return planTakeStashed(request, context);
    case 'branchFromStash':
      return planBranchFromStash(request, context);
    case 'resolve':
      return planResolve(request, context);
    case 'resolvePlaces':
      return planPlaces(request, context);
    case 'restoreFiles':
      return planRestoreFiles(request, context);
    case 'bisectStart':
      return planBisectStart(request, context);
    case 'bisectMark':
      return planBisectMark(request, context);
    case 'bisectReset':
      return planBisectReset(context);
    case 'addWorktree':
      return planAddWorktree(request, context);
    case 'removeWorktree':
      return planRemoveWorktree(context);
    case 'updateSubmodules':
      return planUpdateSubmodules(request, context);
    case 'addSubmodule':
      return planAddSubmodule(request, context);
    case 'removeSubmodule':
      return planRemoveSubmodule(request, context);
    case 'showFolders':
      return planShowFolders(request, context);
    case 'showAllFolders':
      return planShowAllFolders(context);
    case 'trackLargeFiles':
      return planTrackLargeFiles(request, context);
    case 'untrackLargeFiles':
      return planUntrackLargeFiles(request, context);
    case 'downloadLargeFiles':
      return planDownloadLargeFiles(context);
    case 'addHook':
      return planAddHook(request, context);
    case 'toggleHook':
      return planToggleHook(request, context);
    case 'startSigning':
      return planStartSigning(request, context);
    case 'stopSigning':
      return planStopSigning(context);
    case 'createTag':
      return planCreateTag(request, context);
    case 'deleteTag':
      return planDeleteTag(request, context);
    case 'pushTag':
      return planPushTag(request, context);
    case 'renameTag':
      return planRenameTag(request, context);
    case 'pushAllTags':
      return planPushAllTags(context);
    case 'addRemote':
      return planAddRemote(request, context);
    case 'editRemote':
      return planEditRemote(request, context);
    case 'removeRemote':
      return planRemoveRemote(request, context);
    case 'deleteRemoteBranch':
      return planDeleteRemoteBranch(request, context);
    case 'setIdentity':
      return planSetIdentity(request, context);
    case 'setPreference':
      return planSetPreference(request, context);
    case 'setNote':
      return planSetNote(request, context);
    case 'pushNotes':
      return planPushNotes(request, context);
    case 'getNotes':
      return planGetNotes(request, context);
    case 'forgetSolution':
      return planForgetSolution(request, context);
    case 'forgetAllSolutions':
      return planForgetAllSolutions(context);
    case 'optimize':
      return planOptimize(context);
    case 'deleteIgnored':
      return planDeleteIgnored(request, context);
    case 'fetch':
      return planFetch(request.prune, context);
    case 'getFullHistory':
      return planFullHistory(request, context);
    case 'pull':
      return planPull(request, context);
    case 'push':
      return planPush(request, context);
    case 'continue':
      return planContinue(context);
    case 'skip':
      return planSkip(context);
    case 'abort':
      return planAbort(context);
  }
}

/** These don’t touch files, commits or branches on this computer. */
export const SETTINGS_ONLY = [
  'pushTag',
  'pushAllTags',
  'addRemote',
  'editRemote',
  'removeRemote',
  'deleteRemoteBranch',
  'setUpstream',
  'setIdentity',
  'setPreference',
  'pushNotes',
] as const satisfies readonly OperationRequest['type'][];

const ALLOWED_IN_PROGRESS: readonly OperationRequest['type'][] = [
  'stage',
  'unstage',
  'discard',
  'stageLines',
  'unstageLines',
  'discardLines',
  'resolve',
  'resolvePlaces',
  'forgetSolution',
  'fetch',
  'getFullHistory',
  'addWorktree',
  'removeWorktree',
  'addHook',
  'toggleHook',
  'startSigning',
  'stopSigning',
  ...SETTINGS_ONLY,
  'continue',
  'skip',
  'abort',
];

function blockedByProgress(request: PlannableRequest, state: RepoState): Planned | null {
  const { inProgress } = state;
  if (!inProgress) return null;
  const allowed = ALLOWED_IN_PROGRESS.includes(request.type);
  const finishesMerge = request.type === 'commit' && inProgress === 'merge' && !request.amend;
  const addsOne = request.type === 'commit' && state.editing !== undefined;
  if (allowed || finishesMerge || addsOne) return null;
  return refuse(`A ${inProgress} is in progress.`, `Finish or abort the ${inProgress} first.`);
}

// Files

const HUGE = 'Large files like these make every copy of the project bigger for good, and GitHub refuses files over 100 MB. Consider Git LFS under Project setup.';

function planStage(paths: string[], context: PlanContext): Planned {
  const { state, markers, huge } = context;
  const known = new Set([...state.unstaged, ...state.conflicted].map((file) => file.path));
  const wanted = paths.filter((path) => known.has(path));
  if (wanted.length === 0) return refuse('There’s nothing to stage.');
  return accept({
    title: `Stage ${countFiles(wanted)}`,
    summary: 'Marks these changes to be part of your next commit.',
    steps: withPaths(
      ['add', '--all', ...outsideFlag(context), '--'],
      wanted,
      'Adds the current version of the files to the staging area.',
    ),
    risk: markers.length + huge.length > 0 ? 'caution' : 'routine',
    warnings: [
      ...(markers.length > 0 ? ['These files still contain conflict markers (<<<<<<< and >>>>>>>).'] : []),
      ...(huge.length > 0 ? [HUGE] : []),
    ],
    ...(markers.length > 0
      ? { files: { heading: 'Files with conflict markers', paths: markers } }
      : huge.length > 0
        ? { files: { heading: 'Files over 50 MB', paths: huge } }
        : {}),
    undo: { available: false, note: 'You can unstage the files at any time.' },
    confirmLabel: markers.length + huge.length > 0 ? 'Stage anyway' : 'Stage',
    doneMessage: `Staged ${countFiles(wanted)}.`,
    restorePoint: false,
    state,
  });
}

function planUnstage(paths: string[], { state }: PlanContext): Planned {
  const requested = new Set(paths);
  const files = state.staged.filter((file) => requested.has(file.path));
  if (files.length === 0) return refuse('There’s nothing to unstage.');
  // A staged rename is two entries, and unstaging only one would leave half of it behind.
  const wanted = files.flatMap((file) => (file.kind === 'renamed' ? [file.origPath!, file.path] : [file.path]));
  const command = state.head.oid ? ['restore', '--staged', '--'] : ['rm', '--cached', '--quiet', '--'];
  return accept({
    title: `Unstage ${countFiles(files)}`,
    summary: 'Leaves these changes out of your next commit. The files themselves don’t change.',
    steps: withPaths(command, wanted, 'Takes the files out of the staging area.'),
    risk: 'routine',
    undo: { available: false, note: 'You can stage the files again at any time.' },
    confirmLabel: 'Unstage',
    doneMessage: `Unstaged ${countFiles(files)}.`,
    restorePoint: false,
    state,
  });
}

function planDiscard(paths: string[], { state, unrecoverable }: PlanContext): Planned {
  const requested = new Set(paths);
  const all = state.unstaged.filter((file) => requested.has(file.path));
  if (all.length === 0) return refuse('There are no changes to discard.');
  // Restoring files doesn’t reach into submodules, so it would seem to work and change nothing.
  const files = all.filter((file) => !file.submodule);
  const others = all.filter((file) => file.submodule);
  if (files.length === 0) {
    return refuse(
      `“${others[0]!.path}” is a repository of its own.`,
      'Open its folder to discard changes there, or get the recorded version under Project setup.',
    );
  }
  const nested = files.find((file) => file.path.endsWith('/'));
  if (nested) {
    return refuse(`“${nested.path}” contains another Git repository.`, 'Delete that folder yourself if you don’t need it.');
  }
  const untracked = files.filter((file) => file.kind === 'untracked').map((file) => file.path);
  const tracked = files.filter((file) => file.kind !== 'untracked').map((file) => file.path);
  const lost = untracked.filter((path) => unrecoverable.includes(path));
  const steps = [
    ...withPaths(['restore', '--'], tracked, 'Puts back the last staged or committed version of the files.'),
    ...withPaths(['clean', '--force', '--'], untracked, 'Deletes the new files that Git isn’t tracking yet.'),
  ];
  return accept({
    title: `Discard changes in ${countFiles(files)}`,
    summary:
      untracked.length === 0
        ? 'Removes your unstaged edits from these files.'
        : tracked.length === 0
          ? 'Deletes these new files.'
          : 'Removes your unstaged edits, and deletes the files that are new.',
    steps,
    deletes: untracked,
    risk: 'danger',
    warnings: [
      ...(lost.length > 0 ? [`Undo can’t bring back ${lost.join(', ')}, because it’s larger than the restore point limit.`] : []),
      ...(others.length > 0 ? [`This leaves out ${others.map((file) => file.path).join(', ')}, which is a repository of its own.`] : []),
    ],
    files: { heading: 'Files affected', paths: files.map((file) => file.path) },
    undo: state.inProgress
      ? { available: false, note: `Undo isn’t available during a ${state.inProgress}.` }
      : lost.length > 0
        ? { available: true, note: 'You can undo this, except for the large files named above.' }
        : UNDO_YES,
    confirmLabel: 'Discard changes',
    label: `Discard changes in ${countFiles(files)}`,
    doneMessage: `Discarded changes in ${countFiles(files)}.`,
    state,
  });
}

// Commits

function planCommit(
  request: { message: string; amend: boolean; all: boolean; skipHooks?: boolean; coAuthors?: Person[]; empty?: boolean },
  context: PlanContext,
): Planned {
  const { state, headCommit, huge } = context;
  const message = request.message.trim();
  if (state.conflicted.length > 0) {
    return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  }
  if (request.amend && !headCommit) return refuse('There’s no commit to amend yet.');
  if (!message && !request.amend) return refuse('Write a commit message first.');
  const empty = request.empty === true;
  if (empty) {
    if (request.amend) return refuse('Amending changes the last commit. A commit without changes is a new one.');
    if (!state.head.oid) return refuse('This project has no commits yet.', 'Make your first commit with files in it.');
    if (state.inProgress) return refuse(`A ${state.inProgress} is in progress.`, `Finish or abort the ${state.inProgress} first.`);
    if (state.staged.length > 0) return refuse('You have staged changes.', 'Commit them, or unstage them first.');
  }
  const stagesEverything = request.all && !empty && state.unstaged.length > 0;
  if (state.staged.length === 0 && !stagesEverything && !request.amend && !empty && state.inProgress !== 'merge') {
    return state.unstaged.length > 0
      ? refuse('Nothing is staged.', 'Stage the changes you want in this commit.')
      : refuse('There’s nothing to commit.');
  }
  const { coAuthors = [] } = request;
  for (const { name, email } of coAuthors) {
    const problem = identityProblem(name.trim(), email.trim());
    if (problem) return refuse(problem);
  }
  // Without a new message, they go at the end of the one that’s there.
  const old = headCommit ? [headCommit.subject, headCommit.body].filter(Boolean).join('\n\n') : '';
  const full = coAuthors.length > 0 ? withCoAuthors(message || old, coAuthors) : message;
  const published = request.amend && headCommit!.published;
  const subject = message.split('\n')[0]! || headCommit?.subject || '';
  return accept({
    title: request.amend ? 'Amend the last commit' : empty ? 'Commit without changes' : 'Commit',
    summary: request.amend
      ? 'Replaces the last commit with a new one that includes your staged changes.'
      : empty
        ? 'Adds a commit that changes no files. Pushing it starts automatic builds again.'
        : 'Saves your staged changes as a new step in the history.',
    steps: [
      ...(stagesEverything ? [step(['add', '--all', ...outsideFlag(context)], 'Stages every change.')] : []),
      step(
        ['commit', ...(request.amend ? ['--amend'] : []), ...(empty ? ['--allow-empty'] : []), ...(request.skipHooks ? ['--no-verify'] : []), ...(full ? ['--message', full] : ['--no-edit'])],
        request.amend ? 'Rewrites the last commit.' : 'Creates the commit.',
      ),
    ],
    risk: request.amend || huge.length > 0 ? 'caution' : 'routine',
    warnings: [...(published ? [PUBLISHED_WARNING] : []), ...(huge.length > 0 ? [HUGE] : [])],
    ...(huge.length > 0 ? { files: { heading: 'Files over 50 MB', paths: huge } } : {}),
    undo: state.editing ? { available: true, note: 'Undo takes back the whole rebase, and not only this commit.' } : UNDO_YES,
    confirmLabel: request.amend ? 'Amend commit' : huge.length > 0 ? 'Commit anyway' : 'Commit',
    label: `${request.amend ? 'Amend' : 'Commit'} “${shorten(subject)}”`,
    doneMessage: request.amend ? 'Amended the last commit.' : `Committed “${shorten(subject)}”.`,
    state,
  });
}

function planUncommit({ state, headCommit }: PlanContext): Planned {
  if (!headCommit) return refuse('There’s no commit to take back.');
  if (headCommit.parents.length === 0) return refuse('This is the first commit, so there’s nothing to go back to.');
  if (headCommit.parents.length > 1) {
    return refuse('The last commit is a merge.', 'Revert it instead, or use Undo if you just made it here.');
  }
  return accept({
    title: 'Take back the last commit',
    summary: `Removes “${shorten(headCommit.subject)}” from the history and keeps its changes staged, so you can fix and commit them again.`,
    steps: [step(['reset', '--soft', 'HEAD~1'], 'Moves the branch back one commit without touching your files.')],
    risk: 'caution',
    warnings: headCommit.published ? [PUBLISHED_WARNING] : [],
    undo: UNDO_YES,
    confirmLabel: 'Take back commit',
    label: `Take back “${shorten(headCommit.subject)}”`,
    doneMessage: 'Took back the last commit. Its changes are staged.',
    state,
  });
}

function planRevert(commit: string, { state, target }: PlanContext): Planned {
  if (!isObjectId(commit) || !target) return refuse('That commit wasn’t found.');
  if (!target.inHead) {
    return refuse('That commit isn’t part of the current branch.', 'Switch to a branch that contains it first.');
  }
  const isMerge = target.parents.length > 1;
  return accept({
    title: 'Revert a commit',
    summary: `Adds a new commit that does the opposite of “${shorten(target.subject)}”. The original stays in the history, so this is safe on shared branches.`,
    steps: [
      step(
        ['revert', '--no-edit', ...(isMerge ? ['--mainline', '1'] : []), commit],
        isMerge
          ? 'Creates a commit that removes everything the merge brought in.'
          : 'Creates a commit that reverses the change.',
      ),
    ],
    risk: 'safe',
    undo: UNDO_YES,
    confirmLabel: 'Revert commit',
    label: `Revert “${shorten(target.subject)}”`,
    doneMessage: `Reverted “${shorten(target.subject)}”.`,
    state,
  });
}

// Branches

function planCreateBranch(
  request: { name: string; startPoint?: string; checkout: boolean },
  { state, target, orphans }: PlanContext,
): Planned {
  const problem = branchNameProblem(request.name) ?? branchNameConflict(request.name, localNames(state));
  if (problem) return refuse(problem);
  const { startPoint } = request;
  const ref = startPoint ? findStart(state, startPoint) : null;
  // A branch or tag that was chosen and is gone must not turn into something else that Git finds by that name.
  if (startPoint && (!target || (!ref && !isObjectId(startPoint)))) {
    return refuse('The starting point wasn’t found.', 'Choose where the branch starts.');
  }
  if (!state.head.oid) return refuse('Make your first commit before creating branches.');
  const start = startPoint ? [startArgument(state, startPoint)] : [];
  // Starting from origin/main would otherwise make a plain push go to main.
  const noTrack = ref?.kind === 'remote' ? ['--no-track'] : [];
  const current = state.head.branch === null ? startPoint === state.head.oid : ref?.kind === 'local' && ref.name === state.head.branch;
  const from = !startPoint || current ? '' : ` from ${ref ? refArgument(state, ref) : isObjectId(startPoint) ? startPoint.slice(0, 7) : startPoint}`;
  return accept({
    title: 'Create a branch',
    summary: request.checkout
      ? `Creates “${request.name}”${from} and switches to it. New commits go there and leave other branches alone.`
      : `Creates “${request.name}”${from} and stays where you are.`,
    steps: [
      request.checkout
        ? step(['switch', ...noTrack, '--create', request.name, ...start], 'Creates the branch and switches to it.')
        : step(['branch', ...noTrack, request.name, ...start], 'Creates the branch.'),
    ],
    ...orphanNotice(orphans, 'safe'),
    // The steps only have the name of a branch or tag, which can move after the preview.
    ...(target ? { seal: target.oid } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Create branch',
    label: `Create branch ${request.name}`,
    doneMessage: request.checkout ? `Created and switched to ${request.name}.` : `Created ${request.name}.`,
    state,
  });
}

function planSwitch(branch: string, context: PlanContext): Planned {
  const { state } = context;
  if (branch.startsWith('-')) return refuse(`The branch name “${branch}” starts with a dash.`);
  if (!findRef(state, 'local', branch)) return refuse(`There’s no branch named “${branch}”.`);
  if (state.head.branch === branch) return refuse(`You’re already on “${branch}”.`);
  const other = openElsewhere(state, branch);
  if (other) {
    return refuse(
      `“${branch}” is open in the folder “${other.name}”, and a branch can only be open once.`,
      'Open that folder instead.',
    );
  }
  return accept({
    title: 'Switch branch',
    summary: `Changes your files to match “${branch}”.${carriesChanges(state)}`,
    steps: [step(['switch', branch], 'Updates your files and moves you to the branch.')],
    ...orphanNotice(context.orphans, 'safe'),
    undo: UNDO_YES,
    confirmLabel: 'Switch',
    label: `Switch to ${branch}`,
    doneMessage: `Switched to ${branch}.`,
    state,
  });
}

function planTrack(remoteBranch: string, context: PlanContext): Planned {
  const { state } = context;
  if (remoteBranch.startsWith('-')) return refuse(`The branch name “${remoteBranch}” starts with a dash.`);
  if (!findRef(state, 'remote', remoteBranch)) return refuse(`There’s no remote branch named “${remoteBranch}”.`);
  const parts = splitRemoteBranch(state, remoteBranch);
  if (!parts) return refuse(`The remote for “${remoteBranch}” no longer exists.`);
  const nameProblem = branchNameProblem(parts.branch);
  if (nameProblem) return refuse(nameProblem);
  const conflict = branchNameConflict(parts.branch, localNames(state));
  if (conflict) return refuse(conflict, `Switch to your local “${parts.branch}” instead.`);
  return accept({
    title: 'Work on a remote branch',
    summary: `Creates your own “${parts.branch}” that follows “${remoteBranch}”, and switches to it.${carriesChanges(state)}`,
    steps: [
      step(
        ['switch', '--create', parts.branch, '--track', remoteBranch],
        'Creates a local branch linked to the remote one and switches to it.',
      ),
    ],
    ...orphanNotice(context.orphans, 'safe'),
    undo: UNDO_YES,
    confirmLabel: 'Create and switch',
    label: `Switch to ${remoteBranch}`,
    doneMessage: `Switched to ${parts.branch}, which follows ${remoteBranch}.`,
    state,
  });
}

function planCheckoutCommit(commit: string, context: PlanContext): Planned {
  const { state, target } = context;
  if (!isObjectId(commit) || !target) return refuse('That commit wasn’t found.');
  const notice = orphanNotice(context.orphans, 'caution');
  return accept({
    title: 'Look at an older version',
    summary: `Changes your files to how they were at “${shorten(target.subject)}”. You won’t be on any branch (Git calls this a detached HEAD).${carriesChanges(state)}`,
    steps: [step(['switch', '--detach', commit], 'Moves to the commit without a branch.')],
    ...notice,
    warnings: [...notice.warnings, 'To keep any commits you make there, create a branch first.'],
    undo: UNDO_YES,
    confirmLabel: 'Go to commit',
    label: `Go to commit ${commit.slice(0, 7)}`,
    doneMessage: `Now at commit ${commit.slice(0, 7)}, without a branch.`,
    state,
  });
}

function planRename(from: string, to: string, { state }: PlanContext): Planned {
  if (from.startsWith('-')) return refuse(`The branch name “${from}” starts with a dash.`);
  const ref = findRef(state, 'local', from);
  if (!ref) return refuse(`There’s no branch named “${from}”.`);
  const problem =
    branchNameProblem(to) ?? (to === from ? 'Enter a different name.' : branchNameConflict(to, localNames(state)));
  if (problem) return refuse(problem);
  return accept({
    title: 'Rename a branch',
    summary: `Renames “${from}” to “${to}” on this computer.`,
    steps: [step(['branch', '--move', from, to], 'Renames the branch.')],
    risk: 'safe',
    warnings: ref.upstream ? [`The remote branch keeps its name, “${ref.upstream}”.`] : [],
    undo: UNDO_YES,
    confirmLabel: 'Rename',
    label: `Rename ${from} to ${to}`,
    doneMessage: `Renamed ${from} to ${to}.`,
    state,
  });
}

function planDelete(branch: string, { state, orphans }: PlanContext): Planned {
  if (branch.startsWith('-')) return refuse(`The branch name “${branch}” starts with a dash.`);
  const ref = findRef(state, 'local', branch);
  if (!ref) return refuse(`There’s no branch named “${branch}”.`);
  if (state.head.branch === branch) {
    return refuse('You’re on this branch right now.', 'Switch to another branch, then delete it.');
  }
  const other = openElsewhere(state, branch);
  if (other) return refuse(`“${branch}” is open in the folder “${other.name}”.`, 'Remove that folder first.');
  const losesCommits = orphans.total > 0;
  return accept({
    title: 'Delete a branch',
    summary: losesCommits
      ? `Deletes “${branch}”, including ${countCommits(orphans.total)} that exist nowhere else.`
      : `Deletes “${branch}”. All of its commits are still on another branch or tag.`,
    steps: [
      step(
        ['branch', '--delete', '--force', branch],
        losesCommits
          ? 'Deletes the branch even though it isn’t merged.'
          : 'Deletes the branch. The check above already confirmed its commits are safe.',
      ),
    ],
    risk: losesCommits ? 'danger' : 'safe',
    warnings: ref.upstream && !ref.upstreamGone ? [`The remote branch “${ref.upstream}” isn’t deleted.`] : [],
    ...(losesCommits ? { commits: { heading: 'Commits only on this branch', ...orphans } } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Delete branch',
    label: `Delete branch ${branch}`,
    doneMessage: `Deleted ${branch}.`,
    state,
  });
}

function planMerge(
  request: { source: string; strategy: MergeStrategy; prefer?: 'ours' | 'theirs'; along?: boolean },
  context: PlanContext,
): Planned {
  const { state, target, incoming, predictedConflicts } = context;
  const source = findMergeable(state, request.source);
  if (!source || !target) return refuse(`There’s no branch named “${request.source}”.`);
  if (!state.head.oid) return refuse('Make your first commit before merging.');
  if (source.kind === 'local' && source.name === state.head.branch) {
    return refuse('You can’t merge a branch into itself.');
  }
  const into = state.head.branch ? `“${state.head.branch}”` : 'the current commit';
  if (target.inHead) return refuse(`${state.head.branch ? into : 'The current commit'} already has everything from “${source.name}”.`);
  if (request.strategy === 'ff-only' && !target.containsHead) {
    return refuse('Both branches have new commits, so a fast-forward isn’t possible.', 'Choose another way to merge.');
  }
  if (request.strategy === 'rebase') return planRebaseOnto(source, context, request.along);
  const flags = { auto: [], 'no-ff': ['--no-ff'], 'ff-only': ['--ff-only'], squash: ['--squash'] }[request.strategy];
  const fastForward = target.containsHead && (request.strategy === 'auto' || request.strategy === 'ff-only');
  const squash = request.strategy === 'squash';
  // Moving forward, there’s nothing to choose between.
  const prefer = target.containsHead ? undefined : request.prefer;
  const winner = prefer === 'ours' ? into : `“${source.name}”`;
  const summary = squash
    ? `Stages everything from “${source.name}” as one change. You write the commit yourself afterwards.`
    : fastForward
      ? `Moves ${into} forward to include ${countCommits(incoming.total)} from “${source.name}”. No merge commit is needed.`
      : `Combines ${countCommits(incoming.total)} from “${source.name}” into ${into} with a merge commit.`;
  return accept({
    title: 'Merge a branch',
    summary: prefer ? `${summary} Where both changed the same lines, the version from ${winner} wins without asking you.` : summary,
    steps: [
      step(
        ['merge', ...flags, ...(prefer ? ['-X', prefer] : []), ...(squash || fastForward ? [] : ['--no-edit']), refArgument(state, source)],
        squash ? 'Stages the combined changes without committing.' : 'Brings the changes into your branch.',
      ),
    ],
    ...(prefer ? preferNotice(predictedConflicts, winner) : conflictNotice(predictedConflicts)),
    commits: { heading: 'Commits you’ll get', ...incoming },
    undo: UNDO_YES,
    confirmLabel: 'Merge',
    label: `Merge ${source.name}`,
    doneMessage: squash ? `Staged the changes from ${source.name}. Commit them when ready.` : `Merged ${source.name}.`,
    state,
  });
}

/** What to look at afterwards when one side wins every conflict. */
function preferNotice(predicted: string[] | null, winner: string): Pick<OperationPlan, 'risk' | 'warnings'> & Partial<Pick<OperationPlan, 'files'>> {
  if (predicted?.length === 0) return { risk: 'safe', warnings: [] };
  return {
    risk: 'caution',
    warnings: [
      `The other side’s changes to those lines are left out, so check the result. Git still asks when one side deleted a file that the other changed.`,
    ],
    ...(predicted ? { files: { heading: `Files where ${winner} wins`, paths: predicted } } : {}),
  };
}

/** Like pulling with a rebase, but from any branch. */
function planRebaseOnto(source: Ref, context: PlanContext, along?: boolean): Planned {
  const { state, target, incoming, outgoing, predictedConflicts, rewritesPublished, hasMerges } = context;
  if (!state.head.branch) return refuse('You’re not on a branch.', 'Switch to a branch first.');
  if (hasTrackedChanges(state) && !context.along) return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');
  const notice = conflictNotice(predictedConflicts);
  const isOwn = !target!.containsHead;
  const stack = readStack(context, isOwn ? context.moving : new Set(), along);
  // Someone can have this on by default, so say it either way.
  const others = stack.stacked.length === 0 ? [] : [along ? '--update-refs' : '--no-update-refs'];
  return accept({
    title: 'Put your commits on top',
    summary: isOwn
      ? `Moves your ${countCommits(outgoing.total)} on “${state.head.branch}” so that ${outgoing.total === 1 ? 'it comes' : 'they come'} after everything in “${source.name}”. The history stays in one line, without a merge commit. Git calls this a rebase.`
      : `Moves “${state.head.branch}” forward to include ${countCommits(incoming.total)} from “${source.name}”. You have no commits of your own to move.`,
    steps: [
      step(
        ['rebase', ...(hasMerges ? ['--rebase-merges'] : []), ...others, refArgument(state, source)],
        hasMerges
          ? 'Builds your commits again on top of the other branch, and does your merges again too.'
          : 'Builds your commits again, one by one, on top of the other branch.',
      ),
    ],
    ...notice,
    risk: isOwn ? 'caution' : 'safe',
    warnings: [
      ...(rewritesPublished
        ? ['Some of your commits are already on a remote. They get new IDs, so you’d have to force push, which affects anyone who has them.']
        : []),
      ...stack.warnings,
      ...notice.warnings,
    ],
    ...(isOwn ? { commits: { heading: 'Your commits, which get new IDs', ...outgoing } } : {}),
    stacked: stack.stacked,
    undo: UNDO_YES,
    confirmLabel: 'Put on top',
    label: `Put ${state.head.branch} on top of ${source.name}`,
    doneMessage: `${state.head.branch} now comes after ${source.name}.`,
    state,
  });
}

// Remotes

function planFetch(prune: boolean, { state }: PlanContext): Planned {
  if (state.remotes.length === 0) return refuse('This repository has no remote to fetch from.');
  return accept({
    title: 'Fetch',
    summary: 'Checks the remote for new commits. Your files and branches stay the same.',
    steps: [
      step(
        ['fetch', '--all', ...(prune ? ['--prune'] : [])],
        prune
          ? 'Downloads new commits and forgets remote branches that were deleted.'
          : 'Downloads new commits from every remote.',
      ),
    ],
    risk: 'routine',
    undo: UNDO_NOT_NEEDED,
    confirmLabel: 'Fetch',
    doneMessage: 'Fetched the latest commits.',
    restorePoint: false,
    state,
  });
}

function planPull({ strategy, along }: { strategy: PullStrategy; along?: boolean }, context: PlanContext): Planned {
  const { state, incoming, outgoing, target, predictedConflicts, hasMerges } = context;
  if (!state.head.branch) return refuse('You’re not on a branch.', 'Switch to a branch first.');
  if (!state.head.upstream) {
    return refuse('This branch isn’t linked to a remote branch yet.', 'Push it once to create the link.');
  }
  if (!target) return refuse(`The remote branch “${state.head.upstream}” no longer exists.`);
  // Without that, Git leaves out merges and puts their commits in one line.
  const flag = { merge: '--no-rebase', rebase: hasMerges ? '--rebase=merges' : '--rebase', 'ff-only': '--ff-only' }[strategy];
  const explanation = {
    merge: 'Downloads new commits and merges them into your branch.',
    rebase: 'Downloads new commits, then replays your own commits on top of them.',
    'ff-only': 'Downloads new commits and adds them only if you have none of your own.',
  }[strategy];
  const rewrites = strategy === 'rebase' && outgoing.total > 0;
  const notice = conflictNotice(predictedConflicts);
  const { replaced = 0, dropped = 0, behind } = state.head;
  const stack = readStack(context, rewrites ? context.moving : new Set(), along);
  // Pulling has no option for this, only a setting.
  const others = stack.stacked.length === 0 ? [] : ['-c', `rebase.updateRefs=${along ?? false}`];
  return accept({
    title: 'Pull',
    summary: `Gets new commits from “${state.head.upstream}” and combines them with yours.`,
    steps: [step([...others, 'pull', flag, ...(strategy === 'merge' ? ['--no-edit'] : [])], explanation)],
    risk: replaced + dropped > 0 ? 'caution' : notice.risk,
    warnings: [
      ...(replaced === 0
        ? []
        : replaced < behind
          ? [`This branch had ${replaced} of the ${behind} new commits before you changed its history. Pulling brings them back.`]
          : [`This branch had ${behind === 1 ? 'this commit' : 'these commits'} before you changed its history. Pulling brings ${behind === 1 ? 'it' : 'them'} back. To replace ${behind === 1 ? 'it' : 'them'} on the remote, force push instead.`]),
      // With “rebase”, Git leaves these out by itself.
      ...(replaced === 0 && dropped > 0 && strategy === 'merge'
        ? [`Someone changed the history of this branch on the remote. Pulling brings back ${countCommits(dropped)} from the old version.${dropped < outgoing.total ? ' Replaying your commits instead leaves them out.' : ''}`]
        : []),
      ...notice.warnings,
      ...(rewrites ? [`Your ${countCommits(outgoing.total)} not yet pushed will get new IDs.`] : []),
      ...stack.warnings,
    ],
    stacked: stack.stacked,
    ...(notice.files ? { files: notice.files } : {}),
    ...(incoming.total > 0 ? { commits: { heading: 'New on the remote at the last fetch', ...incoming } } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Pull',
    label: `Pull ${state.head.upstream}`,
    doneMessage: `Pulled from ${state.head.upstream}.`,
    state,
  });
}

function planPush(request: { force: boolean; remote?: string; upTo?: string }, context: PlanContext): Planned {
  const { state, incoming, outgoing, target, upTo } = context;
  const { branch, upstream } = state.head;
  if (!state.head.oid) return refuse('Make your first commit before pushing.');
  if (!branch) return refuse('You’re not on a branch.', 'Create a branch for these commits, then push it.');
  if (state.remotes.length === 0) {
    return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  }
  const undo = {
    available: false,
    note: 'Undo can’t take back a push, because other people may already have it. You can revert commits instead.',
  };
  if (request.upTo && !upTo) return refuse('That commit isn’t part of the current branch.', 'Switch to its branch first.');
  if (upTo && request.force) return refuse('A force push replaces the remote branch with everything you have.', 'Push without choosing a commit.');
  const source = upTo ? upTo.commit.oid : refArgument(state, findRef(state, 'local', branch)!);
  const last = upTo && `“${shorten(upTo.commit.subject || '(no message)')}”`;
  const stays = !upTo || upTo.newer === 0 ? '' : ` ${upTo.newer === 1 ? 'The newer commit stays' : `The ${upTo.newer} newer commits stay`} on your computer.`;

  if (!target || !upstream) {
    const previous = upstream ? splitRemoteBranch(state, upstream) : null;
    const remote = request.remote ?? previous?.remote ?? defaultRemote(state)!;
    if (!state.remotes.includes(remote)) return refuse(`There’s no remote named “${remote}”.`);
    if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t push to it.`);
    return accept({
      title: 'Publish branch',
      summary: `Uploads “${branch}” to “${remote}” for the first time${last ? `, up to ${last},` : ''} and links the two.${stays}`,
      steps: upTo
        ? [
            step(['push', remote, `${source}:refs/heads/${branch}`], 'Uploads the commits as a branch with this name.'),
            step(['branch', `--set-upstream-to=${remote}/${branch}`, ...(branch.startsWith('-') ? [] : [branch])], 'Remembers where the branch goes.'),
          ]
        : [step(['push', '--set-upstream', remote, source], 'Uploads the branch and remembers where it goes.')],
      risk: 'safe',
      ...(outgoing.total > 0 ? { commits: { heading: 'Commits to upload', ...outgoing } } : {}),
      undo,
      confirmLabel: 'Publish branch',
      doneMessage: `Published ${branch} to ${remote}.`,
      restorePoint: false,
      state,
    });
  }

  const destination = splitRemoteBranch(state, upstream);
  if (!destination) return refuse(`The remote for “${upstream}” no longer exists.`);
  if (destination.remote.startsWith('-')) return refuse(`The remote name “${destination.remote}” starts with a dash, so GitPlex won’t push to it.`);
  if (outgoing.total === 0 && incoming.total === 0) return refuse(last ? `${last} is already pushed.` : 'Everything is already pushed.');
  if (incoming.total > 0 && !request.force) {
    if (state.head.replaced === state.head.behind && state.head.behind > 0) {
      return refuse(
        `The remote still has ${countCommits(state.head.behind)} that this branch had before you changed its history.`,
        'Force push to replace what’s there. Pulling would bring the old version back.',
      );
    }
    return outgoing.total === 0
      ? refuse('You have nothing to push, and the remote has new commits.', 'Pull to get them.')
      : refuse(`The remote has ${countCommits(incoming.total)} you don’t have.`, 'Pull first, then push again.');
  }
  const sameName = destination.branch === branch;
  const refspec = sameName && !upTo ? source : `${source}:refs/heads/${destination.branch}`;
  const overwrites = incoming.total > 0;
  // Naming the exact commit means a background fetch can’t quietly widen what gets overwritten.
  const lease = overwrites ? [`--force-with-lease=${destination.branch}:${target.oid}`] : [];
  return accept({
    title: overwrites ? 'Force push' : 'Push',
    summary: overwrites
      ? `Replaces “${upstream}” with your version and removes ${countCommits(incoming.total)} from it.`
      : `Uploads ${countCommits(outgoing.total)} to “${upstream}”${last ? `, up to ${last}` : ''}.${stays}`,
    steps: [
      step(
        ['push', ...lease, destination.remote, refspec],
        overwrites
          ? 'Overwrites the remote branch, but only if nobody pushed since your last fetch.'
          : 'Uploads your commits.',
      ),
    ],
    risk: overwrites ? 'danger' : sameName ? 'safe' : 'caution',
    warnings: [
      ...(overwrites ? ['Anyone who has these commits will have trouble with their next pull. Tell them first.'] : []),
      ...(sameName ? [] : [`Your branch “${branch}” goes to a branch with another name, “${upstream}”.`]),
    ],
    commits: overwrites
      ? { heading: 'Commits removed from the remote', ...incoming }
      : { heading: 'Commits to upload', ...outgoing },
    undo,
    confirmLabel: overwrites ? 'Force push' : 'Push',
    doneMessage: overwrites ? `Replaced ${upstream} with your version.` : `Pushed to ${upstream}.`,
    restorePoint: false,
    state,
  });
}

// Actions that stopped halfway

function planContinue({ state }: PlanContext): Planned {
  const kind = state.inProgress;
  if (!kind) return refuse('There’s nothing to continue.');
  if (state.conflicted.length > 0) {
    return refuse(
      `${countFiles(state.conflicted)} still ${state.conflicted.length === 1 ? 'has' : 'have'} conflicts.`,
      'Resolve and stage them first.',
    );
  }
  if (state.editing) return planContinueEditing(state.editing, state);
  const changed = [...state.staged, ...state.unstaged].some((file) => file.kind !== 'untracked');
  if (!changed && (kind === 'cherry-pick' || kind === 'revert')) {
    return refuse('With these choices, there’s nothing left to commit.', 'Skip this commit instead.');
  }
  return accept({
    title: `Finish the ${kind}`,
    summary: `Completes the ${kind} with the choices you staged.`,
    steps: [
      kind === 'merge'
        ? step(['commit', '--no-edit'], 'Creates the merge commit.')
        : step([kind, '--continue'], `Carries on with the ${kind}.`),
    ],
    risk: 'routine',
    undo: UNDO_YES,
    confirmLabel: `Finish ${kind}`,
    label: `Finish ${kind}`,
    doneMessage: `Finished the ${kind}.`,
    state,
  });
}

/** Git adds what’s staged to the commit by itself, and doesn’t go on while there are other changes. */
function planContinueEditing({ subject, moved }: StoppedCommit, state: RepoState): Planned {
  const edited = state.unstaged.filter((file) => file.kind !== 'untracked');
  const hasStaged = state.staged.length > 0;
  if (moved && (hasStaged || edited.length > 0)) {
    return refuse('You have changes that aren’t in a commit.', 'Commit or discard them, then continue.');
  }
  if (hasStaged && edited.length > 0) {
    return refuse('Some of your changes are staged, and some aren’t.', 'Stage the others too, or discard them.');
  }
  const changes = hasStaged || edited.length > 0;
  const name = `“${shorten(subject || '(no message)')}”`;
  return accept({
    title: 'Continue the rebase',
    summary: changes ? `Adds your changes to ${name}, and builds the newer commits again on top.` : `Leaves ${name} as it is now, and builds the newer commits again.`,
    steps: [
      ...(edited.length > 0 ? [step(['add', '--update'], 'Stages your changes to files that Git tracks.')] : []),
      step(['rebase', '--continue'], changes ? 'Puts the changes into the commit, and carries on.' : 'Carries on with the rebase.'),
    ],
    risk: 'routine',
    undo: UNDO_YES,
    confirmLabel: 'Continue',
    label: 'Finish rebase',
    doneMessage: 'Rewrote your commits.',
    state,
  });
}

function planAbort({ state }: PlanContext): Planned {
  const kind: InProgressKind | null = state.inProgress;
  if (!kind) return refuse('There’s nothing to abort.');
  return accept({
    title: `Abort the ${kind}`,
    summary: `Goes back to how things were before the ${kind} started. ${state.editing ? 'Changes you made in the meantime' : 'Conflicts you already resolved'} are thrown away.`,
    steps: [step([kind, '--abort'], `Stops the ${kind} and restores your branch.`)],
    risk: 'caution',
    undo: { available: false, note: `To try again, start the ${kind} again.` },
    confirmLabel: `Abort ${kind}`,
    label: `Abort ${kind}`,
    doneMessage: `Aborted the ${kind}.`,
    state,
  });
}
