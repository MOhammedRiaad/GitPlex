import { forkChoice } from '../../../src/shared/fork';
import type { Mode, OperationRequest, RepoState } from '../../../src/shared/types';
import type { IconName } from '../components/Icon';
import type { HostClient } from './client';
import { currentVersion } from './format';
import type { FormLists } from './operations';

/** Everything the “What do you want to do?” list knows. Pure, so that tests can read all of it. */

export const GROUPS = ['daily', 'fix', 'find', 'share', 'setup'] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_TITLES: Record<Group, string> = {
  daily: 'Daily work',
  fix: 'Fix a mistake',
  find: 'Find something',
  share: 'Share',
  setup: 'Set up',
};

/** Where a guided action sends the user. `editor` is somewhere only the user can go, such as a file. */
export type Place = { view: 'graph' | 'setup' | 'editor' | 'compare' } | { view: 'sidebar'; section: string };

export type Choice =
  | { kind: 'start'; operation: OperationRequest; lists?: FormLists }
  | { kind: 'open'; open: (client: Pick<HostClient, 'request'>) => Promise<unknown> }
  /** Opens the list of the latest commits, to change them. */
  | { kind: 'editCommits' }
  /** Names in “quotes” are exactly the labels of that place, with … where a name goes. */
  | { kind: 'guide'; place: Place; instruction: string };

export interface Action {
  id: string;
  title: string;
  sentence: string;
  icon: IconName;
  /** Git’s words and everyday ones, for the search. */
  words: string;
  /** Shown before anything is typed. */
  group?: Group;
  /** Only Expert mode shows it in its usual place. */
  expert?: boolean;
  /** Why it can’t work now, or null. Only the obvious cases: the planner checks the rest. */
  unavailable?: (repo: RepoState) => string | null;
  choose: (repo: RepoState, mode: Mode) => Choice;
}

type Check = (repo: RepoState) => string | null;

const needsCommit: Check = (repo) => (repo.head.oid ? null : 'Make your first commit first.');
const needsRemote: Check = (repo) => (repo.remotes.length > 0 ? null : 'This project isn’t connected to a remote.');
const needsBranch: Check = (repo) => (repo.head.branch ? null : 'You aren’t on a branch.');
export const needsNothingUnderWay: Check = (repo) => (repo.inProgress ? `Finish or abort the ${repo.inProgress} first.` : null);
const needsChanges: Check = (repo) => (repo.staged.length + repo.unstaged.length > 0 ? null : 'There are no changes.');
const needsStaged: Check = (repo) => (repo.staged.length > 0 ? null : 'Stage some changes first.');
const needsUnstaged: Check = (repo) => (repo.unstaged.length > 0 ? null : 'There are no changes that aren’t staged.');
const needsStash: Check = (repo) => (repo.stashes.length > 0 ? null : 'There are no stashed changes.');
const needsTag: Check = (repo) => (repo.refs.some((ref) => ref.kind === 'tag') ? null : 'There are no tags.');
const needsOtherBranch: Check = (repo) =>
  repo.refs.some((ref) => ref.kind === 'local' && ref.name !== repo.head.branch) ? null : 'You have no other branch.';

/** The first reason that applies. */
const all =
  (...checks: Check[]): Check =>
  (repo) =>
    checks.map((check) => check(repo)).find((reason) => reason !== null) ?? null;

const rewriting = all(needsCommit, needsNothingUnderWay);

const start = (operation: OperationRequest, lists?: FormLists): Choice => ({ kind: 'start', operation, ...(lists ? { lists } : {}) });
const guide = (place: Place, instruction: string): Choice => ({ kind: 'guide', place, instruction });
const inSidebar = (section: string, instruction: string): Choice => guide({ view: 'sidebar', section }, instruction);
const inGraph = (instruction: string): Choice => guide({ view: 'graph' }, instruction);
const inSetup = (instruction: string): Choice => guide({ view: 'setup' }, instruction);
const inEditor = (instruction: string): Choice => guide({ view: 'editor' }, instruction);
const open = (run: (client: Pick<HostClient, 'request'>) => Promise<unknown>): Choice => ({ kind: 'open', open: run });

/** For what’s behind “More actions” in a commit’s details. */
const more = (label: string, which = 'Select the commit') => inGraph(`${which}, open “More actions” and choose “${label}”.`);
/** The current branch next to what it pushes to, as the command does. The tab lets the user pick others. */
export function compareSides({ head }: RepoState): { left: string; right: string } {
  const left = currentVersion(head)!;
  return { left, right: head.upstream && !head.upstreamGone ? `refs/remotes/${head.upstream}` : left };
}

/** The one the other actions use when nobody said which. */
const mainRemote = ({ remotes }: RepoState) => (remotes.includes('origin') ? 'origin' : remotes[0]!);
const needsNotes: Check = (repo) => (repo.notes ? null : 'There are no notes yet.');

const copyTarget = (repo: RepoState) => repo.head.branch ?? 'the current commit';
/** Says how to get to what only Expert mode shows. */
const asExpert = (mode: Mode, instruction: string) =>
  mode === 'expert' ? instruction : `Switch to Expert mode at the bottom of the sidebar first. Then: ${instruction}`;

export const ACTIONS: readonly Action[] = [
  // Daily work
  {
    id: 'commit',
    title: 'Save your changes as a commit',
    sentence: 'Records the changes you choose, with a message that says why.',
    icon: 'commit',
    words: 'git commit save checkpoint snapshot record my work message',
    group: 'daily',
    unavailable: all(needsChanges, (repo) => (repo.conflicted.length > 0 ? 'Resolve the conflicts first.' : null)),
    choose: (repo) =>
      inSidebar('Commit', `Write a commit message, then choose “${repo.staged.length === 0 && repo.unstaged.length > 0 ? 'Stage all and commit' : 'Commit'}”.`),
  },
  {
    id: 'commitWithoutChanges',
    title: 'Start an automatic build again',
    sentence: 'Makes a commit that changes no files.',
    icon: 'commit',
    words: 'git commit --allow-empty empty commit without changes trigger rebuild rerun ci pipeline deploy',
    expert: true,
    unavailable: all(needsCommit, needsNothingUnderWay, (repo) => (repo.staged.length > 0 ? 'Commit or unstage your staged changes first.' : null)),
    choose: (_repo, mode) => inSidebar('Commit', asExpert(mode, 'Write a commit message, then choose “Commit without changes”.')),
  },
  {
    id: 'stage',
    title: 'Choose what goes into the next commit',
    sentence: 'Stages whole files, so that only they are committed.',
    icon: 'code:add',
    words: 'git add stage staging include files index',
    group: 'daily',
    unavailable: needsUnstaged,
    choose: () => inSidebar('Not staged', 'Under “Not staged”, choose “Stage …” next to a file, or “Stage all”.'),
  },
  {
    id: 'unstage',
    title: 'Leave a file out of the next commit',
    sentence: 'Takes files out of what’s staged. Your changes stay.',
    icon: 'code:remove',
    words: 'git restore staged unstage reset remove from staging',
    unavailable: needsStaged,
    choose: () => inSidebar('Staged', 'Under “Staged”, choose “Unstage …” next to a file, or “Unstage all”.'),
  },
  {
    id: 'lines',
    title: 'Choose single lines to stage',
    sentence: 'Commits, or throws away, only some of the lines you changed in a file.',
    icon: 'choose-lines',
    words: 'git add patch -p hunk partial lines part of a file',
    unavailable: needsChanges,
    choose: () => inSidebar('Not staged', 'Under “Not staged” or “Staged”, choose “Choose lines in …” next to a file.'),
  },
  {
    id: 'switchBranch',
    title: 'Switch to another branch',
    sentence: 'Changes your files to what another branch has.',
    icon: 'branch',
    words: 'git switch checkout change branch move to wrong branch',
    group: 'daily',
    unavailable: needsOtherBranch,
    choose: () => inSidebar('Branches', 'Under “Branches”, choose the branch you want to work on.'),
  },
  {
    id: 'createBranch',
    title: 'Create a new branch',
    sentence: 'Starts a separate line of work from any branch, without touching the others.',
    icon: 'branch',
    words: 'git branch checkout -b switch -c new feature topic base start from main',
    group: 'daily',
    unavailable: needsCommit,
    choose: () => start({ type: 'createBranch', name: '', checkout: true }),
  },
  {
    id: 'fetch',
    title: 'Check the remote for new commits',
    sentence: 'Fetches what others did, without changing your files.',
    icon: 'fetch',
    words: 'git fetch download update remote changes',
    group: 'daily',
    unavailable: needsRemote,
    choose: (_repo, mode) => start({ type: 'fetch', prune: mode === 'expert' }),
  },
  {
    id: 'pull',
    title: 'Get new commits from the remote',
    sentence: 'Pulls what others pushed into your current branch.',
    icon: 'pull',
    words: 'git pull update download sync merge rebase latest',
    group: 'daily',
    unavailable: all(needsRemote, needsBranch, (repo) =>
      repo.head.upstream && !repo.head.upstreamGone ? null : 'This branch isn’t published yet.',
    ),
    choose: () => start({ type: 'pull', strategy: 'merge' }),
  },
  {
    id: 'push',
    title: 'Upload your commits to the remote',
    sentence: 'Pushes your branch, or publishes it the first time.',
    icon: 'push',
    words: 'git push publish upload share send sync set-upstream',
    group: 'daily',
    unavailable: all(needsRemote, needsCommit, needsBranch),
    choose: () => start({ type: 'push', force: false }),
  },
  {
    id: 'forcePush',
    title: 'Replace what’s on the remote',
    sentence: 'Force pushes your branch after its history changed.',
    icon: 'force-push',
    words: 'git push --force --force-with-lease overwrite rewritten after rebase amend',
    expert: true,
    unavailable: all(needsRemote, needsCommit, needsBranch),
    choose: () => start({ type: 'push', force: true }),
  },
  {
    id: 'stash',
    title: 'Put your changes aside',
    sentence: 'Stashes what you haven’t committed, to bring it back later.',
    icon: 'stash',
    words: 'git stash shelve save for later clean working tree not ready',
    group: 'daily',
    unavailable: all(needsCommit, needsChanges),
    choose: (repo) => {
      const changed = new Map([...repo.unstaged, ...repo.staged].map((file) => [file.path, file]));
      const files = [...changed.values()].filter(({ path }) => !path.endsWith('/')).sort((a, b) => a.path.localeCompare(b.path));
      return start({ type: 'stash', message: '', untracked: true }, { files });
    },
  },
  {
    id: 'applyStash',
    title: 'Bring back stashed changes',
    sentence: 'Puts changes you put aside back into your files.',
    icon: 'stash',
    words: 'git stash apply pop unstash restore get my changes back',
    unavailable: needsStash,
    choose: () => inSidebar('Stashes', 'Under “Stashes”, choose the changes you want back.'),
  },
  {
    id: 'dropStash',
    title: 'Delete stashed changes',
    sentence: 'Throws away a stash that you don’t need.',
    icon: 'code:trash',
    words: 'git stash drop clear remove',
    unavailable: needsStash,
    choose: () => inSidebar('Stashes', 'Under “Stashes”, choose “Delete stash …” next to it.'),
  },
  {
    id: 'takeStashed',
    title: 'Get one file out of a stash',
    sentence: 'Brings back only some files, and keeps the stash.',
    icon: 'code:insert',
    words: 'git stash show checkout file from stash single',
    unavailable: needsStash,
    choose: () => inSidebar('Stashes', 'Under “Stashes”, choose “Show what’s in …”, then “Get only …” next to the file.'),
  },
  {
    id: 'branchFromStash',
    title: 'Continue a stash on a new branch',
    sentence: 'Brings stashed changes back where they were made, on a branch of their own.',
    icon: 'branch',
    words: 'git stash branch conflict apply fails',
    unavailable: needsStash,
    choose: () => inSidebar('Stashes', 'Under “Stashes”, choose “Bring back … on a new branch” next to it.'),
  },

  {
    id: 'forgetSolution',
    title: 'Solve a conflict again that Git filled in',
    sentence: 'Forgets the remembered solution of a file, and brings the conflict back.',
    icon: 'code:discard',
    words: 'git rerere forget checkout --merge remembered resolution wrong reuse recorded',
    unavailable: (repo) => (repo.remembered?.length ? null : 'Git hasn’t filled in any file from memory.'),
    choose: () => inSidebar('Conflicts', 'Under “Conflicts”, choose “Forget and settle again: …” next to the file.'),
  },

  // Fix a mistake
  {
    id: 'undo',
    title: 'Undo the last action',
    sentence: 'Takes back the last thing you did with GitPlex, including your files.',
    icon: 'undo',
    words: 'undo reset reflog mistake oops go back revert what I did',
    group: 'fix',
    unavailable: (repo) => (repo.undo ? null : 'There’s nothing to undo.'),
    choose: () => start({ type: 'undo' }),
  },
  {
    id: 'redo',
    title: 'Redo what you undid',
    sentence: 'Does again the last action that you undid.',
    icon: 'redo',
    words: 'redo again',
    unavailable: (repo) => (repo.redo ? null : 'There’s nothing to redo.'),
    choose: () => start({ type: 'redo' }),
  },
  {
    id: 'uncommit',
    title: 'Undo your last commit',
    sentence: 'Takes back the latest commit, and keeps its changes in your files.',
    icon: 'undo',
    words: 'git reset --soft HEAD~1 uncommit undo my commit too early wrong',
    group: 'fix',
    unavailable: rewriting,
    choose: () => start({ type: 'uncommit' }),
  },
  {
    id: 'editCommits',
    title: 'Change, reorder or combine earlier commits',
    sentence: 'Rewrites messages, squashes, reorders or drops commits.',
    icon: 'edit-commits',
    words: 'git rebase -i interactive squash fixup reword drop amend message history typo reorder order move swap',
    group: 'fix',
    unavailable: rewriting,
    choose: () => ({ kind: 'editCommits' }),
  },
  {
    id: 'amend',
    title: 'Add something to your last commit',
    sentence: 'Amends the latest commit with what you staged, or a new message.',
    icon: 'add-to-commit',
    words: 'git commit --amend forgot a file fix the last commit message',
    expert: true,
    unavailable: rewriting,
    choose: (_repo, mode) => inSidebar('Commit', asExpert(mode, 'Tick “Amend the last commit”, then choose “Amend commit”.')),
  },
  {
    id: 'discard',
    title: 'Throw away changes in a file',
    sentence: 'Puts a file back to how it was, so your edits are gone.',
    icon: 'discard-changes',
    words: 'git restore checkout -- clean discard revert file reset',
    group: 'fix',
    unavailable: needsUnstaged,
    choose: () => inSidebar('Not staged', 'Under “Not staged”, choose “Discard changes in …” next to a file, or “Discard all”.'),
  },
  {
    id: 'moveCommits',
    title: 'Move commits to a new branch',
    sentence: 'For commits that went onto the wrong branch.',
    icon: 'move-branch',
    words: 'git branch reset wrong branch committed on main by mistake',
    group: 'fix',
    unavailable: all(needsCommit, needsNothingUnderWay, needsBranch),
    choose: () => start({ type: 'moveCommits', commit: '', name: '' }),
  },
  {
    id: 'revert',
    title: 'Undo a commit with a new one',
    sentence: 'Takes back what a commit did, without changing the history. Safe for pushed commits.',
    icon: 'revert',
    words: 'git revert back out undo pushed commit',
    group: 'fix',
    unavailable: needsCommit,
    choose: () => inGraph('Select the commit, then choose “Revert commit”.'),
  },
  {
    id: 'revertCommits',
    title: 'Undo several commits at once',
    sentence: 'Takes back a commit and everything newer, with new commits.',
    icon: 'revert',
    words: 'git revert range several commits',
    unavailable: needsCommit,
    choose: () =>
      inGraph('Select the oldest commit to take back, open “More actions” and choose “Revert from here to now”. Or select several commits with Ctrl or Shift and choose “Revert these commits”.'),
  },
  {
    id: 'goBack',
    title: 'Go back to an earlier version',
    sentence: 'Makes your files as they were then, with a new commit.',
    icon: 'code:history',
    words: 'git restore --source earlier version roll back return old',
    unavailable: needsCommit,
    choose: () => more('Go back to this version', 'Select the version'),
  },
  {
    id: 'combineCommits',
    title: 'Combine your latest commits into one',
    sentence: 'Turns a commit and every newer one into a single commit.',
    icon: 'combine-commits',
    words: 'git reset --soft squash many commits into one',
    unavailable: rewriting,
    choose: () =>
      inGraph('Select the oldest commit to combine, open “More actions” and choose “Combine from here to now”. Or select several commits with Ctrl or Shift and choose “Combine into one”.'),
  },
  {
    id: 'splitCommit',
    title: 'Split a commit in two',
    sentence: 'Puts some files or lines of a commit into a commit of their own.',
    icon: 'split-commit',
    words: 'git rebase edit split separate too big',
    unavailable: rewriting,
    choose: () => more('Split this commit'),
  },
  {
    id: 'stopToEdit',
    title: 'Change the files of an older commit',
    sentence: 'Stops at that commit so that you can edit it, then builds the newer ones again.',
    icon: 'code:debug-pause',
    words: 'git rebase edit stop amend old commit',
    unavailable: rewriting,
    choose: () => more('Stop here to change files'),
  },
  {
    id: 'addToCommit',
    title: 'Add staged changes to an older commit',
    sentence: 'Puts a forgotten change into the commit where it belongs.',
    icon: 'add-to-commit',
    words: 'git commit --fixup rebase --autosquash absorb forgot file',
    unavailable: all(rewriting, needsStaged),
    choose: () => start({ type: 'addToCommit', commit: '' }),
  },
  {
    id: 'spreadChanges',
    title: 'Spread changes over older commits',
    sentence: 'Puts each staged change into the commit that last changed those lines.',
    icon: 'code:list-tree',
    words: 'git absorb fixup autosquash distribute fixes',
    unavailable: all(rewriting, needsStaged),
    choose: () => start({ type: 'spreadChanges', pushed: false }),
  },
  {
    id: 'changeAuthor',
    title: 'Change who a commit is from',
    sentence: 'Fixes the name or email address on your commits.',
    icon: 'code:account',
    words: 'git commit --amend --reset-author wrong name email author identity',
    unavailable: rewriting,
    choose: () => more('Change the author'),
  },
  {
    id: 'moveBranch',
    title: 'Move your branch to another commit',
    sentence: 'Points the current branch somewhere else, and says what happens to your changes.',
    icon: 'move-branch',
    words: 'git reset --hard --soft --mixed move branch back',
    unavailable: all(needsCommit, needsNothingUnderWay, needsBranch),
    choose: (repo) => more(`Move ${repo.head.branch} here`),
  },
  {
    id: 'removeFromHistory',
    title: 'Remove a file from the whole history',
    sentence: 'For a password or a huge file that was committed by mistake.',
    icon: 'code:eraser',
    words: 'git filter-repo filter-branch BFG password secret token key large file leaked credentials',
    group: 'fix',
    unavailable: rewriting,
    choose: () => start({ type: 'removeFromHistory', path: '', ignore: true }),
  },
  {
    id: 'restoreFiles',
    title: 'Get back lost work',
    sentence: 'Finds files and commits from before an action, or ones you deleted.',
    icon: 'code:history',
    words: 'git reflog fsck recover lost deleted file commit disappeared restore',
    group: 'fix',
    choose: () => inSidebar('Recover', 'Open “Recover lost work”, then choose what you want back.'),
  },
  {
    id: 'abort',
    title: 'Stop the merge or rebase that’s under way',
    sentence: 'Brings everything back to how it was before it started.',
    icon: 'code:circle-slash',
    words: 'git merge --abort rebase --abort cancel cherry-pick revert conflict give up',
    group: 'fix',
    unavailable: (repo) => (repo.inProgress ? null : 'Nothing is under way.'),
    choose: () => start({ type: 'abort' }),
  },

  // Combine work
  {
    id: 'merge',
    title: 'Merge a branch into yours',
    sentence: 'Brings the commits of another branch into the current one.',
    icon: 'merge',
    words: 'git merge combine join branches into main',
    group: 'daily',
    unavailable: all(needsCommit, needsNothingUnderWay, needsOtherBranch),
    choose: () => inSidebar('Branches', 'Under “Branches”, choose “Merge … into the current branch” next to the branch.'),
  },
  {
    id: 'cherryPick',
    title: 'Copy a commit to your branch',
    sentence: 'Cherry-picks one commit from somewhere else.',
    icon: 'copy-commit',
    words: 'git cherry-pick copy take commit from another branch',
    unavailable: rewriting,
    choose: (repo) => inGraph(`Select the commit, then choose “Copy to ${copyTarget(repo)}”.`),
  },
  {
    id: 'copyCommits',
    title: 'Copy several commits to your branch',
    sentence: 'Cherry-picks a chosen set of commits from another branch.',
    icon: 'copy-commit',
    words: 'git cherry-pick range several commits backport',
    unavailable: rewriting,
    choose: (repo) =>
      guide({ view: 'compare' }, `Choose the other branch at the top, then choose “Copy commits to ${copyTarget(repo)}”. Commits that you see in the graph can also be selected there with Ctrl or Shift, and copied from there.`),
  },
  {
    id: 'pickFiles',
    title: 'Copy or revert only some files of a commit',
    sentence: 'Takes what a commit changed in the files you choose, and nothing else.',
    icon: 'copy-commit',
    words: 'git cherry-pick revert part of a commit some files only',
    unavailable: rewriting,
    choose: () => inGraph('Select the commit, open “More actions” and choose “Copy only some files” or “Revert only some files”.'),
  },
  {
    id: 'takeVersion',
    title: 'Get a file as it was in a commit',
    sentence: 'Replaces a file in your folder with an older version of it.',
    icon: 'code:insert',
    words: 'git checkout -- restore --source old version of one file',
    unavailable: needsCommit,
    choose: () => inGraph('Select the commit, then choose “Get this version of …” next to the file.'),
  },

  // Branches
  {
    id: 'renameBranch',
    title: 'Rename a branch',
    sentence: 'Gives a branch another name.',
    icon: 'code:edit',
    words: 'git branch -m move rename',
    unavailable: needsCommit,
    choose: () => inSidebar('Branches', 'Under “Branches”, choose “Rename …” next to the branch.'),
  },
  {
    id: 'deleteBranch',
    title: 'Delete a branch',
    sentence: 'Removes a branch that you don’t need. GitPlex can bring it back.',
    icon: 'code:trash',
    words: 'git branch -d -D remove delete',
    unavailable: needsOtherBranch,
    choose: () => inSidebar('Branches', 'Under “Branches”, choose “Delete …” next to the branch.'),
  },
  {
    id: 'deleteBranches',
    title: 'Clean up finished branches',
    sentence: 'Deletes the branches whose work is already in the main branch.',
    icon: 'code:clear-all',
    words: 'git branch -d merged gone prune delete many tidy',
    unavailable: needsOtherBranch,
    choose: () => start({ type: 'deleteBranches', branches: [] }),
  },
  {
    id: 'trackBranch',
    title: 'Work on a branch from the remote',
    sentence: 'Makes your own copy of a branch that someone else pushed.',
    icon: 'remote',
    words: 'git switch --track checkout origin remote branch of a colleague',
    unavailable: needsRemote,
    choose: () => inSidebar('Branches', 'Under “Branches”, open “On the remote” and choose the branch.'),
  },
  {
    id: 'updateBranch',
    title: 'Update a branch without switching to it',
    sentence: 'Gets new commits for a branch that isn’t checked out.',
    icon: 'pull',
    words: 'git fetch origin branch:branch fast forward update main',
    unavailable: needsRemote,
    choose: () => inSidebar('Branches', 'Under “Branches”, choose “Update … without switching to it” next to a branch with new commits.'),
  },
  {
    id: 'setUpstream',
    title: 'Link a branch to a remote branch',
    sentence: 'Sets which remote branch yours pushes to and pulls from.',
    icon: 'code:link',
    words: 'git branch --set-upstream-to tracking upstream',
    expert: true,
    unavailable: needsRemote,
    choose: (_repo, mode) => inSidebar('Branches', asExpert(mode, 'Under “Branches”, choose “Choose the remote branch for …” next to yours.')),
  },
  {
    id: 'deleteRemoteBranch',
    title: 'Delete a branch on the remote',
    sentence: 'Removes it from the server, for everyone.',
    icon: 'code:trash',
    words: 'git push origin --delete remove remote branch',
    unavailable: needsRemote,
    choose: () => inSidebar('Branches', 'Under “Branches”, open “On the remote” and choose “Delete … on the remote”.'),
  },
  {
    id: 'checkoutCommit',
    title: 'Look at an older version',
    sentence: 'Goes to a commit without a branch, which Git calls a detached HEAD.',
    icon: 'code:location',
    words: 'git checkout detached HEAD go to commit old version',
    expert: true,
    unavailable: needsCommit,
    choose: (_repo, mode) => inGraph(asExpert(mode, 'Select the commit, open “More actions” and choose “Go to commit”.')),
  },

  // Find something
  {
    id: 'graph',
    title: 'See the history',
    sentence: 'Opens the commit graph with every branch.',
    icon: 'graph',
    words: 'git log graph history commits branches tree',
    group: 'find',
    choose: () => open((client) => client.request('openGraph', {})),
  },
  {
    id: 'filterGraph',
    title: 'Show only some branches in the graph',
    sentence: 'Hides the other branches, so that the history is easier to read.',
    icon: 'code:filter',
    words: 'git log --first-parent filter focus hide branches main line',
    group: 'find',
    unavailable: needsCommit,
    choose: () => inGraph('Choose “Branches: …” above the history, then pick what to show.'),
  },
  {
    id: 'searchHistory',
    title: 'Find a commit',
    sentence: 'Searches messages, authors, changed text or file names through the whole history.',
    icon: 'code:search',
    words: 'git log --grep -S pickaxe search author message who added',
    group: 'find',
    unavailable: needsCommit,
    choose: () => inGraph('Type in “Find commits”, and choose what to search under “Search in”.'),
  },
  {
    id: 'searchFiles',
    title: 'Search the files of any version',
    sentence: 'Finds text in the files of a branch, tag or commit.',
    icon: 'code:search',
    words: 'git grep search text in files old version',
    unavailable: needsCommit,
    group: 'find',
    choose: (repo) => open((client) => client.request('openSearch', { version: currentVersion(repo.head)! })),
  },
  {
    id: 'compare',
    title: 'Compare branches or commits',
    sentence: 'Shows what one has that the other doesn’t, and which files differ.',
    icon: 'code:git-compare',
    words: 'git diff log .. ... difference compare between',
    group: 'find',
    unavailable: needsCommit,
    choose: (repo) => open((client) => client.request('openCompare', compareSides(repo))),
  },
  {
    id: 'blame',
    title: 'See who changed each line',
    sentence: 'Shows the commit behind every line of a file. Git calls this blame.',
    icon: 'code:person',
    words: 'git blame annotate who wrote this line why',
    group: 'find',
    unavailable: needsCommit,
    choose: () => inEditor('Right-click a file in the Explorer or the editor, and choose “Show Who Changed Each Line”.'),
  },
  {
    id: 'skipInBlame',
    title: 'Skip a commit when looking who changed a line',
    sentence: 'For a commit that only changed the formatting.',
    icon: 'code:debug-step-over',
    words: 'git blame ignore-rev formatting .git-blame-ignore-revs',
    unavailable: needsCommit,
    choose: () => inEditor('Right-click a file and choose “Show Who Changed Each Line”, select a change, then choose “Skip this commit”.'),
  },
  {
    id: 'fileHistory',
    title: 'See the history of a file',
    sentence: 'Lists the commits that changed one file, also from before it was renamed.',
    icon: 'code:history',
    words: 'git log --follow file history',
    unavailable: needsCommit,
    choose: () => inEditor('Right-click a file in the Explorer, and choose “Show File History”.'),
  },
  {
    id: 'bisect',
    title: 'Find the commit that broke something',
    sentence: 'Tries versions in turn until the one that introduced a problem is found.',
    icon: 'find-broken',
    words: 'git bisect run bug worked before now broken regression',
    group: 'find',
    unavailable: all(needsCommit, needsNothingUnderWay, (repo) => (repo.bisect ? 'You’re already looking. Finish that search first.' : null)),
    choose: () => start({ type: 'bisectStart', good: '' }),
  },

  // Share
  {
    id: 'setNote',
    title: 'Add a note to a commit',
    sentence: 'Attaches text to a commit without changing it, so it also works for pushed commits.',
    icon: 'code:note',
    words: 'git notes annotate comment remark pushed commit',
    unavailable: needsCommit,
    choose: () => inGraph('Select the commit, then choose “Add a note”.'),
  },
  {
    id: 'pushNotes',
    title: 'Send your notes to the remote',
    sentence: 'Uploads the notes on commits, which a normal push leaves out.',
    icon: 'push',
    words: 'git push refs/notes share notes publish',
    expert: true,
    unavailable: all(needsRemote, needsNotes),
    choose: (repo) => start({ type: 'pushNotes', remote: mainRemote(repo) }),
  },
  {
    id: 'getNotes',
    title: 'Get notes from the remote',
    sentence: 'Adds the notes that others sent to yours.',
    icon: 'fetch',
    words: 'git fetch notes merge refs/notes download notes',
    expert: true,
    unavailable: needsRemote,
    choose: (repo) => start({ type: 'getNotes', remote: mainRemote(repo) }),
  },
  {
    id: 'openWebsite',
    title: 'Open the project on its website',
    sentence: 'Shows it on GitHub, GitLab, Bitbucket, Azure DevOps or another server, in your browser.',
    icon: 'code:link-external',
    words: 'open in browser remote web page GitHub GitLab view online',
    group: 'share',
    unavailable: needsRemote,
    choose: () => open((client) => client.request('openWebsite', { target: { kind: 'project' } })),
  },
  {
    id: 'startPullRequest',
    title: 'Start a pull request',
    sentence: 'Opens the page that asks for your branch to be merged (a merge request).',
    icon: 'code:git-pull-request',
    words: 'pull request merge request PR MR review propose changes',
    group: 'share',
    unavailable: all(needsRemote, needsCommit, needsBranch),
    choose: (repo) => open((client) => client.request('openWebsite', { target: { kind: 'pullRequest', ref: `refs/heads/${repo.head.branch}` } })),
  },
  {
    id: 'copyLink',
    title: 'Copy a link to lines of a file',
    sentence: 'A link to the committed version, which keeps pointing at the same lines.',
    icon: 'code:link',
    words: 'permalink share url GitHub line link',
    unavailable: all(needsRemote, needsCommit),
    choose: () => inEditor('Select the lines in the editor, right-click, and choose “Copy Link to These Lines”.'),
  },
  {
    id: 'getPullRequest',
    title: 'Try someone’s pull request',
    sentence: 'Downloads a pull request (merge request) to a branch of its own.',
    icon: 'code:git-pull-request',
    words: 'git fetch pull request merge request review PR MR',
    group: 'share',
    unavailable: all(needsRemote, needsCommit),
    choose: (repo) => start({ type: 'getPullRequest', which: '' }, { remotes: repo.remotes }),
  },
  {
    id: 'updateFork',
    title: 'Update your fork',
    sentence: 'Gets what’s new in the project you forked, and sends it to your copy.',
    icon: 'code:repo-forked',
    words: 'git fetch upstream merge sync fork original project',
    group: 'share',
    unavailable: all(needsCommit, (repo) => (forkChoice(repo) ? null : 'Connect the project this is a fork of first.')),
    choose: (repo) => {
      const branches = repo.refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name);
      return start({ type: 'updateFork', ...forkChoice(repo)!, push: true }, { remotes: repo.remotes, branches });
    },
  },
  {
    id: 'createTag',
    title: 'Tag a version',
    sentence: 'Gives a commit a name, such as v1.0.',
    icon: 'code:tag',
    words: 'git tag release version label',
    group: 'share',
    unavailable: needsCommit,
    choose: () => more('Tag this commit'),
  },
  {
    id: 'pushTag',
    title: 'Upload a tag',
    sentence: 'Sends a tag to the remote, so that others see it.',
    icon: 'push',
    words: 'git push origin tag publish release',
    unavailable: all(needsRemote, needsTag),
    choose: () => inSidebar('Tags', 'Under “Tags”, choose “Push …” next to the tag.'),
  },
  {
    id: 'pushAllTags',
    title: 'Upload all your tags',
    sentence: 'Sends every tag to the remote.',
    icon: 'push',
    words: 'git push --tags',
    unavailable: all(needsRemote, needsTag),
    choose: () => start({ type: 'pushAllTags' }),
  },
  {
    id: 'renameTag',
    title: 'Rename a tag',
    sentence: 'Gives a tag another name, and keeps its message and date.',
    icon: 'code:edit',
    words: 'git tag rename move name typo wrong version release',
    unavailable: needsTag,
    choose: () => inSidebar('Tags', 'Under “Tags”, choose “Rename …” next to the tag.'),
  },
  {
    id: 'deleteTag',
    title: 'Delete a tag',
    sentence: 'Removes a tag, here and if you want on the remote.',
    icon: 'code:trash',
    words: 'git tag -d remove release',
    unavailable: needsTag,
    choose: () => inSidebar('Tags', 'Under “Tags”, choose “Delete …” next to the tag.'),
  },
  {
    id: 'releaseNotes',
    title: 'See what’s new in a version',
    sentence: 'Writes release notes from the commits since the version before.',
    icon: 'code:list-unordered',
    words: 'git log release notes changelog version since',
    group: 'share',
    unavailable: needsTag,
    choose: () => inSidebar('Tags', 'Under “Tags”, choose “What’s new in …” next to a tag.'),
  },
  {
    id: 'savePatch',
    title: 'Save commits as a patch',
    sentence: 'Makes a file that someone else can apply to their copy.',
    icon: 'code:export',
    words: 'git format-patch diff email send a change without pushing',
    unavailable: needsCommit,
    choose: () => more('Save as a patch'),
  },
  {
    id: 'applyPatch',
    title: 'Apply a patch',
    sentence: 'Adds the changes from a patch file that someone sent you.',
    icon: 'code:diff',
    words: 'git apply am patch mbox diff file',
    unavailable: needsNothingUnderWay,
    choose: () => open((client) => client.request('choosePatch', {})),
  },
  {
    id: 'saveArchive',
    title: 'Save the project as a zip file',
    sentence: 'All files of one version, without the history.',
    icon: 'code:file-zip',
    words: 'git archive export download zip',
    unavailable: needsCommit,
    choose: () => more('Save as a zip file', 'Select the version'),
  },
  {
    id: 'saveBackup',
    title: 'Back up the whole project',
    sentence: 'Saves every branch and tag in one file.',
    icon: 'code:save',
    words: 'git bundle backup copy usb move computer',
    group: 'share',
    unavailable: needsCommit,
    choose: () => open((client) => client.request('saveBackup', {})),
  },
  {
    id: 'openBackup',
    title: 'Open a backup',
    sentence: 'Creates a project from a backup file.',
    icon: 'code:folder-opened',
    words: 'git bundle clone restore backup',
    choose: () => open((client) => client.request('openBackup', {})),
  },

  // Set up
  {
    id: 'setIdentity',
    title: 'Set your name and email',
    sentence: 'Git writes them into every commit you make.',
    icon: 'code:account',
    words: 'git config user.name user.email who am I identity please tell me who you are',
    group: 'setup',
    choose: () => inSetup('Under “Your name and email”, fill in both and choose “Save”.'),
  },
  {
    id: 'addRemote',
    title: 'Connect to a remote',
    sentence: 'Links the project to a repository on GitHub, GitLab or another server.',
    icon: 'remote',
    words: 'git remote add origin GitHub GitLab Bitbucket Azure upload server URL address',
    group: 'setup',
    choose: (repo) => start({ type: 'addRemote', name: repo.remotes.length === 0 ? 'origin' : '', url: '' }),
  },
  {
    id: 'editRemote',
    title: 'Change the address of a remote',
    sentence: 'For a project that moved, or a switch between HTTPS and SSH.',
    icon: 'remote',
    words: 'git remote set-url rename url moved ssh https',
    unavailable: needsRemote,
    choose: () => inSetup('Under “Remotes”, choose “Change …” next to the remote.'),
  },
  {
    id: 'removeRemote',
    title: 'Disconnect from a remote',
    sentence: 'Forgets a remote. Nothing on the server changes.',
    icon: 'code:debug-disconnect',
    words: 'git remote remove rm delete origin',
    unavailable: needsRemote,
    choose: () => inSetup('Under “Remotes”, choose “Disconnect from …” next to the remote.'),
  },
  {
    id: 'testConnection',
    title: 'Find out why push or pull fails',
    sentence: 'Tests the connection to a remote and says what to do.',
    icon: 'code:plug',
    words: 'password login authentication permission denied publickey 403 certificate connection error',
    group: 'setup',
    unavailable: needsRemote,
    choose: () => inSetup('Under “Remotes”, choose “Test …” next to the remote.'),
  },
  {
    id: 'getFullHistory',
    title: 'Get the full history',
    sentence: 'Downloads the older commits that a quick copy left out.',
    icon: 'fetch',
    words: 'git fetch --unshallow shallow clone depth older commits missing',
    unavailable: (repo) => (repo.shallow ? null : 'This copy already has the whole history.'),
    choose: () => start({ type: 'getFullHistory', branches: true }),
  },
  {
    id: 'ignore',
    title: 'Ignore a file',
    sentence: 'Keeps build results, secrets and other files out of commits.',
    icon: 'code:eye-closed',
    words: 'git ignore .gitignore rm --cached stop tracking untracked env',
    group: 'setup',
    choose: () => inEditor('Right-click the file in the Explorer, and choose “Ignore or Stop Tracking”.'),
  },
  {
    id: 'keepToYourself',
    title: 'Keep your changes to a file private',
    sentence: 'Leaves your edits to a tracked file out of commits.',
    icon: 'code:lock',
    words: 'git update-index --skip-worktree assume-unchanged local settings',
    unavailable: needsUnstaged,
    choose: () => inSidebar('Not staged', 'Under “Not staged”, choose “Keep changes to … to yourself” next to the file.'),
  },
  {
    id: 'renameFile',
    title: 'Rename a file or folder',
    sentence: 'Renames it with Git, so that its history stays with it.',
    icon: 'code:edit',
    words: 'git mv rename move file case',
    choose: () => inEditor('Right-click it in the Explorer, and choose “Rename with Git”.'),
  },
  {
    id: 'setRunnable',
    title: 'Let a file run as a program',
    sentence: 'Marks a script as runnable for Mac and Linux, or removes the mark.',
    icon: 'code:terminal',
    words: 'git update-index --chmod=+x executable permission script',
    choose: () => inEditor('Open the file, then run “Let a File Run as a Program, or Stop That” from the Command Palette.'),
  },
  {
    id: 'fixLineEndings',
    title: 'Fix line endings',
    sentence: 'For files that show every line as changed although nobody touched them.',
    icon: 'code:whitespace',
    words: 'git add --renormalize CRLF LF autocrlf .gitattributes Windows',
    choose: () => start({ type: 'fixLineEndings' }),
  },
  {
    id: 'addWorktree',
    title: 'Open a branch in its own folder',
    sentence: 'Works on two branches at once, without stashing.',
    icon: 'worktree',
    words: 'git worktree add second folder another branch at the same time',
    unavailable: needsCommit,
    choose: () => start({ type: 'addWorktree', branch: '', create: true, folder: '' }),
  },
  {
    id: 'removeWorktree',
    title: 'Remove a branch folder',
    sentence: 'Deletes a folder that was made for another branch.',
    icon: 'code:trash',
    words: 'git worktree remove prune',
    unavailable: (repo) => (repo.worktrees.length > 0 ? null : 'There’s no other folder.'),
    choose: () => inSidebar('Folders', 'Under “Folders”, choose “Remove folder …” next to it.'),
  },
  {
    id: 'addSubmodule',
    title: 'Add another repository inside this one',
    sentence: 'Uses another project at an exact version, which Git calls a submodule.',
    icon: 'submodule',
    words: 'git submodule add library dependency',
    unavailable: needsCommit,
    choose: () => start({ type: 'addSubmodule', url: '', folder: '' }),
  },
  {
    id: 'updateSubmodules',
    title: 'Update repositories inside this one',
    sentence: 'Downloads them, or gets the version this project asks for.',
    icon: 'submodule',
    words: 'git submodule update --init --remote empty folder',
    choose: () => inSetup('Under “Repositories inside this one”, choose “Get the newest version of …”, or “Download …” for one that’s missing.'),
  },
  {
    id: 'removeSubmodule',
    title: 'Remove a repository inside this one',
    sentence: 'Takes a submodule out of the project.',
    icon: 'code:trash',
    words: 'git submodule deinit rm',
    choose: () => inSetup('Under “Repositories inside this one”, choose “Remove …” next to it.'),
  },
  {
    id: 'showFolders',
    title: 'Put only some folders on your disk',
    sentence: 'Hides folders you don’t work on, which Git calls a sparse checkout.',
    icon: 'code:folder-opened',
    words: 'git sparse-checkout monorepo large project',
    choose: () => inSetup('Under “Folders on your disk”, pick folders, then choose “Show only the chosen folders”.'),
  },
  {
    id: 'showAllFolders',
    title: 'Show all folders again',
    sentence: 'Brings every folder of the project back to your disk.',
    icon: 'code:folder-opened',
    words: 'git sparse-checkout disable',
    unavailable: (repo) => (repo.sparse ? null : 'All folders are on your disk.'),
    choose: () => start({ type: 'showAllFolders' }),
  },
  {
    id: 'trackLargeFiles',
    title: 'Store large files with Git LFS',
    sentence: 'Keeps videos and images out of the history.',
    icon: 'code:file-media',
    words: 'git lfs track big files too large 100 MB',
    choose: () => start({ type: 'trackLargeFiles', pattern: '' }),
  },
  {
    id: 'untrackLargeFiles',
    title: 'Stop storing files with Git LFS',
    sentence: 'Files that match go back into the normal history from now on.',
    icon: 'code:file-media',
    words: 'git lfs untrack',
    choose: () => inSetup('Under “Large files”, choose “Stop storing … with Git LFS” next to the pattern.'),
  },
  {
    id: 'downloadLargeFiles',
    title: 'Download large files',
    sentence: 'Replaces Git LFS placeholders with the real files.',
    icon: 'code:file-media',
    words: 'git lfs pull install placeholder pointer',
    choose: () => start({ type: 'downloadLargeFiles' }),
  },
  {
    id: 'addHook',
    title: 'Run a check before committing or pushing',
    sentence: 'Runs your tests or another command by itself, which Git calls a hook.',
    icon: 'code:checklist',
    words: 'git hooks pre-commit pre-push lint test automatically',
    choose: () => start({ type: 'addHook', name: 'pre-commit', command: '' }),
  },
  {
    id: 'toggleHook',
    title: 'Turn a check off or on',
    sentence: 'Stops a hook from running, or lets it run again.',
    icon: 'code:checklist',
    words: 'git hooks disable enable no-verify',
    choose: () => inSetup('Under “Checks”, tick or clear the check.'),
  },
  {
    id: 'skipHooks',
    title: 'Commit without running checks',
    sentence: 'For the rare commit that a failing check shouldn’t stop.',
    icon: 'code:debug-step-over',
    words: 'git commit --no-verify skip hooks',
    expert: true,
    unavailable: needsChanges,
    choose: (_repo, mode) => inSidebar('Commit', asExpert(mode, 'Tick “Skip checks” before you commit.')),
  },
  {
    id: 'startSigning',
    title: 'Sign your commits',
    sentence: 'Proves that your commits come from you, with a key only you have.',
    icon: 'code:key',
    words: 'git config commit.gpgsign GPG SSH signature verified',
    choose: () => inSetup('Under “Signed commits”, choose your key, then “Sign my commits” or “Use this key”.'),
  },
  {
    id: 'stopSigning',
    title: 'Stop signing commits',
    sentence: 'New commits aren’t signed anymore.',
    icon: 'code:key',
    words: 'git config commit.gpgsign false GPG',
    choose: () => start({ type: 'stopSigning' }),
  },
  {
    id: 'setPreference',
    title: 'Choose how Git works for you',
    sentence: 'Remember conflict answers, show originals, prune, push tags and allow long paths.',
    icon: 'code:settings',
    words: 'git config rerere diff3 fetch.prune push.followTags core.longpaths settings preferences',
    group: 'setup',
    choose: () => inSetup('Under “How Git works for you”, tick what you want.'),
  },
  {
    id: 'forgetAllSolutions',
    title: 'Forget all remembered conflict solutions',
    sentence: 'Git asks again when a conflict you solved before comes up.',
    icon: 'code:trash',
    words: 'git rerere clear gc rr-cache remembered resolutions',
    choose: () => inSetup('Under “How Git works for you”, choose “Forget them all”.'),
  },
  {
    id: 'speed',
    title: 'Make Git faster in this project',
    sentence: 'Turns on settings that help when a project has very many files or commits.',
    icon: 'code:dashboard',
    words: 'git config core.fsmonitor core.untrackedCache fetch.writeCommitGraph slow performance speed large monorepo',
    choose: () => inSetup('Under “Faster in large projects”, tick what you want.'),
  },
  {
    id: 'activity',
    title: 'See what happened in the project lately',
    sentence: 'Shows how many commits there were, who made them, and which files changed most often.',
    icon: 'code:graph',
    words: 'activity statistics shortlog log numstat contributors authors commits per week chart',
    choose: () => open((client) => client.request('openActivity', {})),
  },
  {
    id: 'optimize',
    title: 'Tidy up the history',
    sentence: 'Makes the project smaller without losing any work.',
    icon: 'code:archive',
    words: 'git gc repack optimize slow big disk space',
    choose: () => start({ type: 'optimize' }),
  },
  {
    id: 'deleteIgnored',
    title: 'Delete ignored files to free space',
    sentence: 'Removes build results and downloads that Git ignores.',
    icon: 'code:trash',
    words: 'git clean -X node_modules build output disk space',
    choose: () => inSetup('Under “Disk space”, pick the files you don’t need, then choose the delete button.'),
  },
  {
    id: 'checkProject',
    title: 'Check the project for damage',
    sentence: 'Looks whether all of the history is there, and repairs what it can.',
    icon: 'code:pulse',
    words: 'git fsck corrupt repair broken object missing',
    choose: () => inSetup('Under “Damage”, choose “Check for damage”.'),
  },
];

export const action = (id: string): Action | undefined => ACTIONS.find((candidate) => candidate.id === id);

const NOT_LISTED = (leftOut: string) => ({ leftOut });

/**
 * Where the list leads for every action there is. The type makes a new one impossible to forget: the value
 * is the id of its entry, or why it has none.
 */
export const LEADS_TO: Record<OperationRequest['type'], string | { leftOut: string }> = {
  stage: 'stage',
  unstage: 'unstage',
  discard: 'discard',
  stageLines: 'lines',
  unstageLines: 'lines',
  discardLines: 'lines',
  commit: 'commit',
  uncommit: 'uncommit',
  createBranch: 'createBranch',
  switchBranch: 'switchBranch',
  trackBranch: 'trackBranch',
  checkoutCommit: 'checkoutCommit',
  renameBranch: 'renameBranch',
  deleteBranch: 'deleteBranch',
  deleteBranches: 'deleteBranches',
  updateBranch: 'updateBranch',
  updateFork: 'updateFork',
  setUpstream: 'setUpstream',
  merge: 'merge',
  moveBranch: 'moveBranch',
  revert: 'revert',
  revertCommits: 'revertCommits',
  removeFromHistory: 'removeFromHistory',
  goBack: 'goBack',
  cherryPick: 'cherryPick',
  pickFiles: 'pickFiles',
  copyCommits: 'copyCommits',
  changeAuthor: 'changeAuthor',
  rebase: 'editCommits',
  splitCommit: 'splitCommit',
  combineCommits: 'combineCommits',
  addToCommit: 'addToCommit',
  spreadChanges: 'spreadChanges',
  moveCommits: 'moveCommits',
  applyPatch: 'applyPatch',
  ignore: 'ignore',
  skipInBlame: 'skipInBlame',
  fixLineEndings: 'fixLineEndings',
  renameFile: 'renameFile',
  setRunnable: 'setRunnable',
  keepToYourself: 'keepToYourself',
  takeVersion: 'takeVersion',
  stash: 'stash',
  applyStash: 'applyStash',
  dropStash: 'dropStash',
  takeStashed: 'takeStashed',
  branchFromStash: 'branchFromStash',
  bisectStart: 'bisect',
  bisectMark: NOT_LISTED('Answered with the buttons that show while a search is under way.'),
  bisectReset: NOT_LISTED('Stops a search, with a button that shows while it’s under way.'),
  bisectRun: 'bisect',
  addWorktree: 'addWorktree',
  removeWorktree: 'removeWorktree',
  updateSubmodules: 'updateSubmodules',
  addSubmodule: 'addSubmodule',
  removeSubmodule: 'removeSubmodule',
  showFolders: 'showFolders',
  showAllFolders: 'showAllFolders',
  trackLargeFiles: 'trackLargeFiles',
  untrackLargeFiles: 'untrackLargeFiles',
  downloadLargeFiles: 'downloadLargeFiles',
  addHook: 'addHook',
  toggleHook: 'toggleHook',
  startSigning: 'startSigning',
  stopSigning: 'stopSigning',
  createTag: 'createTag',
  deleteTag: 'deleteTag',
  renameTag: 'renameTag',
  pushTag: 'pushTag',
  pushAllTags: 'pushAllTags',
  addRemote: 'addRemote',
  editRemote: 'editRemote',
  removeRemote: 'removeRemote',
  deleteRemoteBranch: 'deleteRemoteBranch',
  setIdentity: 'setIdentity',
  setPreference: 'setPreference',
  optimize: 'optimize',
  forgetSolution: 'forgetSolution',
  forgetAllSolutions: 'forgetAllSolutions',
  setNote: 'setNote',
  pushNotes: 'pushNotes',
  getNotes: 'getNotes',
  deleteIgnored: 'deleteIgnored',
  resolve: NOT_LISTED('Only exists during a conflict, next to the files that have one.'),
  resolvePlaces: NOT_LISTED('Only exists during a conflict, in the tab for that file.'),
  restoreFiles: 'restoreFiles',
  fetch: 'fetch',
  getFullHistory: 'getFullHistory',
  pull: 'pull',
  getPullRequest: 'getPullRequest',
  push: 'push',
  continue: NOT_LISTED('Only exists while something is under way, with a button at the top.'),
  skip: NOT_LISTED('Only exists while something is under way, with a button at the top.'),
  abort: 'abort',
  undo: 'undo',
  redo: 'redo',
};

/** Lower case, without accents or curly quotes. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[‘’]/g, '\'')
    .replace(/[“”]/g, '"')
    .toLowerCase();
}

const INDEXED = new WeakMap<Action, { title: string; words: string; sentence: string }>();

function index(entry: Action) {
  let indexed = INDEXED.get(entry);
  if (!indexed) {
    indexed = { title: normalize(entry.title), words: normalize(entry.words), sentence: normalize(entry.sentence) };
    INDEXED.set(entry, indexed);
  }
  return indexed;
}

/** Lower is better: the title starts with it, it’s Git’s name for the action, a title word does, the search words have it, or only the text. */
function rank(word: string, { title, words }: { title: string; words: string }): number {
  if (title.startsWith(word)) return 0;
  if (title.split(/[^\p{L}\p{N}]+/u).some((part) => part.startsWith(word))) return 1;
  // Such as `git stash apply`, which others only mention.
  if (words.startsWith(`git ${word} `)) return 0.5;
  return words.includes(word) ? 2 : 3;
}

/** Words of a question that say nothing about the answer. */
const FILLERS = new Set('a an and am are can could did do does for have how i im in is it me my of on or please should that the this to want was what where with would'.split(' '));

/** The entries that have every typed word that matters, the best matches first. Empty for an empty search. */
export function searchActions(query: string, actions: readonly Action[] = ACTIONS, repo?: RepoState): Action[] {
  const whole = normalize(query).trim();
  const every = whole.split(/\s+/).map((word) => word.replace(/[?!.,;]+$/, '') || word).filter(Boolean);
  const telling = every.filter((word) => !FILLERS.has(word.replaceAll('\'', '')));
  const typed = telling.length > 0 ? telling : every;
  if (typed.length === 0) return [];
  return actions
    .flatMap((entry, position) => {
      const text = index(entry);
      const everything = `${text.title} ${text.sentence} ${text.words}`;
      if (!typed.every((word) => everything.includes(word))) return [];
      const score = text.title.startsWith(whole) ? -1 : typed.reduce((sum, word) => sum + rank(word, text), 0) / typed.length;
      return [{ entry, score, position, blocked: repo && entry.unavailable?.(repo) ? 1 : 0 }];
    })
    // Enter chooses the first one, so of two that fit as well, it’s one that works now.
    .sort((a, b) => a.score - b.score || a.blocked - b.blocked || a.position - b.position)
    .map(({ entry }) => entry);
}

/** What’s shown before anything is typed. Advanced actions stay out in Beginner mode. */
export function suggestedActions(mode: Mode, actions: readonly Action[] = ACTIONS): { group: Group; actions: Action[] }[] {
  return GROUPS.map((group) => ({
    group,
    actions: actions.filter((entry) => entry.group === group && (mode === 'expert' || !entry.expert)),
  })).filter((section) => section.actions.length > 0);
}
