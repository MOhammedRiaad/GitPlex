/** Types shared by the Git engine, the extension host and the webview. No runtime code here. */

export type Mode = 'beginner' | 'expert';

export type FileChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'
  | 'untracked'
  | 'conflicted';

export interface FileChange {
  path: string;
  /** Previous path, for renames and copies. */
  origPath?: string;
  kind: FileChangeKind;
  submodule?: boolean;
  /** For conflicted files, what each side did. */
  conflict?: ConflictKind;
}

/** “Here” is the version you’re on, and “there” the one coming in. */
export type ConflictKind =
  | 'both-changed'
  | 'both-added'
  | 'both-deleted'
  | 'added-here'
  | 'added-there'
  | 'deleted-here'
  | 'deleted-there';

export type InProgressKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface HeadState {
  /** Short branch name, or null when HEAD is detached. */
  branch: string | null;
  /** Null when the repository has no commits yet. */
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Of the commits on the remote, how many this branch had before its history changed. Left out when there are none. */
  replaced?: number;
  /** The upstream is configured but no longer exists. */
  upstreamGone: boolean;
  /** Of the commits to push, how many were on the remote before its history changed. Left out when there are none. */
  dropped?: number;
}

export type RefKind = 'local' | 'remote' | 'tag';

export interface Ref {
  kind: RefKind;
  /** Full name, such as refs/heads/main. */
  fullName: string;
  /** Short name, such as main or origin/main. */
  name: string;
  /** The commit this ref points at. Annotated tags are already resolved. */
  oid: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  upstreamGone?: boolean;
  isHead?: boolean;
}

export interface CommitSummary {
  oid: string;
  parents: string[];
  author: string;
  email: string;
  /** Unix seconds. */
  date: number;
  subject: string;
}

/** Whether a branch has a change: the commit itself, a copy of it, or neither. */
export interface WhereaboutsBranch {
  name: string;
  kind: 'local' | 'remote';
  /** “Undone” means the branch has the commit, and a later one that reverts it. */
  state: 'has' | 'copy' | 'undone' | 'no';
  /** The copy, or the commit that reverts it. */
  commit: string | null;
  main: boolean;
  current: boolean;
}

export interface Whereabouts {
  /** The main branch first, then the current one. */
  branches: WhereaboutsBranch[];
  /** Tags with this change, the oldest first. */
  versions: string[];
  /** How many tags there are. */
  tags: number;
}

export interface LineMatch {
  line: number;
  /** Part of the line when it’s long. */
  text: string;
  /** Where the match is in the text. Left out when that isn’t known. */
  start?: number;
  end?: number;
}

export interface FileMatches {
  path: string;
  matches: LineMatch[];
}

export interface FoundInFiles {
  version: CommitSummary;
  files: FileMatches[];
  /** All lines with a match, also those that aren’t listed. */
  lines: number;
  more: boolean;
}

export interface NoteItem {
  oid: string;
  author: string;
  text: string;
}

export interface NoteGroup {
  title: string;
  items: NoteItem[];
}

/** What a version has that an earlier one doesn’t, for people who use the project. */
export interface ReleaseNotes {
  /** The version it’s compared with, by its full name. Null when there’s no earlier one. */
  since: string | null;
  groups: NoteGroup[];
  /** Authors and co-authors. */
  people: string[];
  /** Commits left out because one of them reverts the other. */
  takenBack: number;
  /** There are more commits than a list has room for. */
  more: boolean;
}

export interface CommitDetails extends CommitSummary {
  body: string;
  files: FileChange[];
  /** True when at least one remote branch contains the commit. */
  published: boolean;
  /** Whether it’s part of the history of the current commit. */
  inHead: boolean;
  /** Null when nobody signed it. */
  signature: Signature | null;
  /** Text attached to it, which isn’t part of the commit. */
  note?: string;
  noteProblem?: string;
}

export interface Signature {
  /**
   * good:      it matches the commit, and the key is known here.
   * bad:       it doesn’t match the commit.
   * expired:   it matches, but the key expired or was revoked.
   * unchecked: this computer doesn’t have what it takes to check it.
   */
  status: 'good' | 'bad' | 'expired' | 'unchecked';
  signer: string | null;
}

export interface UndoEntry {
  id: string;
  label: string;
  /** Unix milliseconds. */
  time: number;
}

export interface Stash {
  /** Stays the same while the position in the list changes. */
  oid: string;
  /** What the user called it, or null when they didn’t name it. */
  name: string | null;
  branch: string | null;
  /** Unix seconds. */
  date: number;
}

/** A file in a stash. Files that Git wasn’t tracking are in a commit of their own. */
export interface StashedFile extends FileChange {
  commit: string;
}

/** A file that isn’t in the project anymore. */
export interface DeletedFile {
  path: string;
  /** The commit that deleted it. */
  commit: CommitSummary;
  /** The commit before that one, which still has it. */
  before: string;
}

export interface DeletedFiles {
  /** The most recently deleted ones first. */
  files: DeletedFile[];
  /** Older ones were left out. */
  more: boolean;
}

/** Names for the two sides of a conflict, so that nobody has to know what “ours” and “theirs” mean. */
export interface ConflictSides {
  ours: string;
  theirs: string;
  /** How far a rebase is, counting from 1. */
  step?: { current: number; total: number };
}

export interface StoppedCommit {
  subject: string;
  /** Someone made another commit since. Then changes need one too, because they don’t go into this one anymore. */
  moved: boolean;
}

export interface BisectState {
  /** Where the search started: a branch name, or a commit ID when there was no branch. */
  start: string;
  /** Git’s names for the two answers. Usually “bad” and “good”. */
  terms: { bad: string; good: string };
  bad: string | null;
  good: string[];
  skipped: string[];
  /** The commit to test now. */
  current: CommitSummary | null;
  /** How many commits could still be the cause. */
  suspects: number;
  /** Roughly how many more answers it takes. */
  checksLeft: number;
  /** Set at the end. More than one commit when skipped ones make it impossible to tell. */
  result: CommitSummary[] | null;
}

/** A folder with its own checked-out branch that shares this repository. */
export interface Worktree {
  path: string;
  name: string;
  /** Null when no branch is checked out there. */
  branch: string | null;
  commit: string | null;
  /** The folder the repository was created in. It can’t be removed. */
  main: boolean;
  current: boolean;
  locked: boolean;
  /** The folder was deleted without telling Git. */
  missing: boolean;
}

export type LineSide = 'staged' | 'unstaged';

export interface DiffLine {
  kind: 'context' | 'added' | 'deleted';
  text: string;
  /** Line numbers on each side, or null when the line isn’t there. */
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffHunk {
  /** The function or section around it, when Git knows. */
  heading: string;
  lines: DiffLine[];
}

/** The changes in one file, to choose lines from. */
export type FileDiff =
  /** `id` changes whenever the content does. */
  | { status: 'lines'; id: string; hunks: DiffHunk[] }
  | { status: 'none' }
  | { status: 'unsupported'; reason: string };

/** Some lines of one file. `diff` is the ID of the changes they were chosen from. */
export interface ChosenLines {
  path: string;
  diff: string;
  /** Positions, counted through all hunks. */
  lines: number[];
}

/** One place where both sides changed the same lines. */
export interface ConflictPlace {
  /** Where it starts in the file, counting from 1. */
  line: number;
  before: string[];
  ours: string[];
  /** How it was before both changes, when Git is set to show that. */
  base: string[] | null;
  theirs: string[];
  after: string[];
}

/** What’s left to decide in a file with conflicts. */
export type ConflictFile =
  /** `id` changes whenever the content does. */
  | { status: 'places'; id: string; places: ConflictPlace[] }
  /** Git left no marks in it, or someone already took them out. */
  | { status: 'unmarked' }
  /** The file has no conflict anymore. */
  | { status: 'none' }
  | { status: 'unsupported'; reason: string };

/** What to keep in one place: one side, or both in this order. */
export type PlaceChoice = 'ours' | 'theirs' | 'ours-theirs' | 'theirs-ours';

export interface CommitPage {
  /** Newest first. */
  items: CommitSummary[];
  total: number;
}

/** How two branches, tags or commits differ. */
export interface Comparison {
  left: CommitSummary;
  right: CommitSummary;
  /** Whether they share any history. */
  related: boolean;
  /** The commit that `files` compares the right side with. */
  from: string;
  onlyLeft: CommitPage;
  onlyRight: CommitPage;
  files: FileChange[];
}

/** What’s damaged or missing in the data that Git keeps. */
export interface Health {
  /** What’s affected, in words. */
  problems: string[];
  /** How many more there are. */
  more: number;
  /** Git can stop at some damage, and then there may be more. */
  complete: boolean;
  /** Oddities that don’t hurt. */
  harmless: number;
  /** Where missing parts could come from. */
  remotes: string[];
  /** What a repair did. */
  fixed: string[];
  /** The folder with the damaged files, after a repair. */
  kept: string | null;
  /** Why a repair couldn’t do more. */
  trouble: string | null;
  /** What Git said. */
  details: string;
}

/** A line that only one version of a commit adds or removes, or has in its message. */
export interface RewriteLine {
  side: 'before' | 'after';
  text: string;
}

/** What two versions of a commit do differently in one file, or in the message when `path` is null. */
export interface RewritePart {
  path: string | null;
  lines: RewriteLine[];
  /** How many more lines there are. */
  more: number;
  /** A file without lines, such as a picture. */
  binary: boolean;
}

/** `around`: the same change, in a file that’s different around it. */
export interface RewritePair {
  kind: 'same' | 'around' | 'changed' | 'added' | 'gone';
  before: CommitSummary | null;
  after: CommitSummary | null;
  parts: RewritePart[];
}

/** Two versions of the same work, commit by commit. */
export interface Rewrite {
  /** Newest first. */
  pairs: RewritePair[];
  /** How many commits one of them has, when that’s too many to compare. */
  tooMany: number | null;
  /** Whether there are merges, which aren’t compared. */
  merges: boolean;
  /** Commits that the newer version only has because it starts from a newer main branch. */
  main: { name: string; commits: number } | null;
}

/** Commits that staged changes can be added to. */
export interface OlderCommits {
  /** Newest first. */
  commits: CommitSummary[];
  /** The newest one that touched the same lines, or null when there’s none among them. */
  suggested: string | null;
  /** The oldest one that isn’t on a remote yet, or the newest commit when there’s no remote. */
  oldestLocal: string | null;
}

/** Why the list of commits that can be edited ends before the first commit of the project. */
export type EditableStop = 'merge' | 'limit' | 'shallow';

export interface EditableCommits {
  /** From HEAD along first parents, newest first. */
  commits: CommitSummary[];
  /** Null when the list reaches the first commit of the project. */
  stop: EditableStop | null;
  /** The subject of the merge that ends the list. */
  merge?: string;
}

/** A branch that probably isn’t needed anymore. */
export interface FinishedBranch {
  name: string;
  /**
   * `merged`: the main branch has all its commits. `same`: it’s at the same commit as the main branch, so
   * it may just be new. `gone`: the remote deleted it, but it has commits that the main branch doesn’t.
   */
  reason: 'merged' | 'same' | 'gone';
  /** When its latest commit was made, in Unix seconds. */
  date: number;
  subject: string;
}

export interface FinishedBranches {
  /** The branch that finished work goes to, or null when that isn’t clear. */
  main: string | null;
  branches: FinishedBranch[];
  /** How many other branches still have commits of their own. */
  others: number;
}

/** What a patch is made from. `after` is the commit before the first one. Without it, only `last`. */
export type PatchSource = { staged: true } | { last: string; after: string | null };

/** What a test of a remote found. Never has a password in it. */
export interface Connection {
  reads: boolean;
  /** Null when that couldn’t be tested. */
  pushes: boolean | null;
  problem: string | null;
  /** What to do about it, one step each. */
  advice: string[];
  /** What Git said. */
  details: string;
}

/** Another repository inside this one, which Git calls a submodule. */
export interface Submodule {
  path: string;
  url: string;
  /** missing: not downloaded. recorded: at the version this project asks for. different: at another one. */
  status: 'missing' | 'recorded' | 'different';
  branch: string | null;
  /** How many files in it have uncommitted changes. */
  changes: number;
}

/** Which folders of the project are on disk. */
export interface ShownFolders {
  active: boolean;
  /** Someone wrote patterns by hand, which can say more than a list of folders. */
  ownPatterns: boolean;
  chosen: string[];
  /** The first two levels of folders in the project. */
  available: string[];
}

export interface LargeFiles {
  /** Version of Git LFS, or null when it isn’t installed. */
  version: string | null;
  /** Which files it stores, such as *.psd. */
  patterns: string[];
  /** How many of them the current commit has. */
  files: number;
  /** How many of those are only placeholders on disk. */
  placeholders: number;
  uploads: LfsUploads;
}

/** ready: pushes upload large files. missing: not set up. blocked: someone else’s pre-push check is in the way. */
export type LfsUploads = 'ready' | 'missing' | 'blocked';

/** A command that Git runs by itself, which Git calls a hook. */
export interface Hook {
  /** Git’s name for the moment it runs, such as pre-commit. */
  name: string;
  enabled: boolean;
  /** Belongs to Git LFS, which stops working without it. */
  lfs: boolean;
}

export interface Hooks {
  folder: string;
  /** The project or a tool decides about the folder, so changes there affect others. */
  shared: boolean;
  items: Hook[];
}

export type NewHook = 'pre-commit' | 'pre-push';

export type KeyFormat = 'openpgp' | 'ssh';

export interface SigningKey {
  format: KeyFormat;
  /** A key ID, or the path of a public key. */
  key: string;
  label: string;
}

export interface Signing {
  enabled: boolean;
  /** The key in use, or null for Git’s own choice. */
  key: string | null;
  /** Keys on this computer. */
  keys: SigningKey[];
  /** Whether this version of Git can sign with SSH keys. */
  ssh: boolean;
}

/** Who new commits are from. */
/** Someone who works on the project. */
export interface Person {
  name: string;
  email: string;
}

export interface Identity {
  name: string | null;
  email: string | null;
  /** This project has its own, instead of the one for every project. */
  own: boolean;
}

/** A server or folder that this repository exchanges commits with. */
export interface Remote {
  name: string;
  /** Without the password, if someone put one in it. */
  url: string;
  hasPassword: boolean;
  /** Where pushes go, when that’s somewhere else. */
  pushUrl: string | null;
}

/** Settings that make Git faster in large projects. They apply to one project, and not to all of them. */
export type SpeedName = 'fileWatcher' | 'untrackedCache' | 'commitGraph';

export type PreferenceName = 'rememberConflicts' | 'showOriginal' | 'pruneBranches' | 'pushTags' | 'longPaths' | SpeedName;

export interface Speed {
  name: SpeedName;
  enabled: boolean;
  /** Why it can’t be changed here. */
  unavailable?: string;
}

export interface Preference {
  name: PreferenceName;
  enabled: boolean;
}

export interface DiskSpace {
  /** Bytes the history takes. */
  history: number;
  /** Files and whole folders that Git ignores. Folders end with a slash. */
  ignored: string[];
}

/** One part of the setup. A problem with one tool shouldn’t hide the others. */
export type Section<T> = { ok: true; value: T } | { ok: false; problem: string };

export type ActivityPeriod = '30d' | '90d' | 'year' | 'all';

export interface ActivityPerson {
  name: string;
  email: string;
  /** Commits they made, alone or together with others. */
  commits: number;
}

/** What happened on a branch over a while. Merges are left out. */
export interface Activity {
  commits: number;
  /** There were more commits than get counted. */
  cut: boolean;
  /** In the order of their names, and not all of them when there are very many. */
  people: ActivityPerson[];
  peopleTotal: number;
  /** When each bar starts, in seconds. */
  weeks: { start: number; commits: number }[];
  weeksPerBar: number;
  /** The files that changed in the most commits. */
  files: { path: string; commits: number }[];
}

export interface ProjectSetup {
  identity: Section<Identity>;
  remotes: Section<Remote[]>;
  submodules: Section<Submodule[]>;
  folders: Section<ShownFolders>;
  largeFiles: Section<LargeFiles>;
  hooks: Section<Hooks>;
  signing: Section<Signing>;
  preferences: Section<Preference[]>;
  speed?: Section<Speed[]>;
  /** How many solutions to conflicts Git remembers here. */
  memory?: Section<number>;
  space: Section<DiskSpace>;
}

/** Lines next to each other that came with the same commit. */
export interface BlameBlock {
  /** Null for lines that aren’t committed yet. */
  commit: string | null;
  /** The number of the first line, counting from 1. */
  first: number;
  lines: string[];
  /** Where these lines were in the file as that commit left it. */
  original: { path: string; first: number };
  /** The version of the file before that commit, or null when the commit created it. */
  previous: FileVersion | null;
}

export interface FileVersion {
  path: string;
  commit: string;
}

/** Who changed each line of a file last. */
export type Blame =
  | {
      status: 'lines';
      blocks: BlameBlock[];
      commits: Record<string, Omit<CommitSummary, 'parents'>>;
      /** Whether Git looked past the commits on the project’s list. Missing when there’s no list. */
      skips?: boolean | 'broken';
    }
  | { status: 'unsupported'; reason: string };

/** Some lines of a file, as they are in a commit. */
export interface LineRange extends FileVersion {
  from: number;
  to: number;
}

export type SearchKind = 'message' | 'text' | 'file';

export interface RepoState {
  root: string;
  name: string;
  head: HeadState;
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
  refs: Ref[];
  remotes: string[];
  inProgress: InProgressKind | null;
  /** Uncommitted changes from before wait in a stash until it’s finished. */
  aside?: boolean;
  /** Set while something is in progress or files have conflicts. */
  sides: ConflictSides | null;
  /** Set while a rebase waits at a commit, so that the user can change it. */
  editing?: StoppedCommit;
  /** Newest first. */
  stashes: Stash[];
  /** Set while looking for the commit that broke something. */
  bisect: BisectState | null;
  /** Every folder with this repository, this one included. Empty when there’s only this one. */
  worktrees: Worktree[];
  /** Only some folders are on disk, which Git calls a sparse checkout. */
  sparse: boolean;
  /** Older commits weren’t downloaded, which Git calls a shallow clone. */
  shallow: boolean;
  /** Files with changes that Git leaves alone, because the user keeps them to themselves. */
  kept: readonly string[];
  /** Folders of submodules that weren’t downloaded yet. */
  missingSubmodules: string[];
  undo: UndoEntry | null;
  redo: UndoEntry | null;
  /** The current branch has lost its commit, which looks like a new project. */
  damaged?: boolean;
  /** Changes when notes on commits do. Left out when there are none. */
  notes?: string;
  /** Files with conflicts that Git settled from memory. */
  remembered?: string[];
}

/** What to show on the website of a remote. The address itself is never chosen by the views. */
export type WebTarget =
  | { kind: 'project' }
  /** By its full name, under refs/heads or refs/remotes. */
  | { kind: 'branch'; ref: string }
  | { kind: 'commit'; commit: string }
  | { kind: 'file'; commit: string; path: string; from?: number; to?: number }
  | { kind: 'pullRequest'; ref: string };

export interface WebsiteInfo {
  /** Some remote has a website, or could have with a setting. */
  available: boolean;
  /** Such as GitHub, or null when that isn’t known. */
  name: string | null;
  /** What the server calls a pull request, when one can be started for the current branch. */
  request: string | null;
}

export interface LogPage {
  commits: CommitSummary[];
  hasMore: boolean;
}

/** One recorded action. Files and branches can be brought back to how they were before it. */
export interface RecoveryEntry extends UndoEntry {
  undone: boolean;
  /** What was checked out before the action. */
  branch: string | null;
  commit: string | null;
  /** The latest commit after it. */
  after: string | null;
}

export interface Recovery {
  /** Newest first. */
  entries: RecoveryEntry[];
  /** Commits that no branch or tag holds anymore. Only the newest of each line. */
  lost: CommitSummary[];
}

/** `edit` stops there, so that the user can change the files. */
export type RebaseAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';

export interface RebaseItem {
  commit: string;
  action: RebaseAction;
  /** The new message, for `reword`. */
  message?: string;
}

export type BisectAnswer = 'good' | 'bad' | 'skip';

/** `rebase` puts your own commits on top instead of merging. */
export type MergeStrategy = 'auto' | 'no-ff' | 'ff-only' | 'squash' | 'rebase';
export type PullStrategy = 'merge' | 'rebase' | 'ff-only';

/**
 * What happens to changes when a branch moves to another commit.
 * staged, unstaged: files stay as they are, and the difference shows up as changes.
 * uncommitted:      files change too, but keep edits that aren’t committed.
 * nothing:          files end up exactly as in the commit.
 */
export type KeepChanges = 'staged' | 'unstaged' | 'uncommitted' | 'nothing';

export type OperationRequest =
  | { type: 'stage'; paths: string[] }
  | { type: 'unstage'; paths: string[] }
  | { type: 'discard'; paths: string[] }
  /**
   * `skipHooks` leaves out the checks that would run before it. `empty` makes a commit without any changes,
   * for starting an automatic build again.
   */
  | { type: 'commit'; message: string; amend: boolean; all: boolean; skipHooks?: boolean; coAuthors?: Person[]; empty?: boolean }
  | { type: 'uncommit' }
  | { type: 'createBranch'; name: string; startPoint?: string; checkout: boolean }
  | { type: 'switchBranch'; branch: string }
  | { type: 'trackBranch'; remoteBranch: string }
  | { type: 'checkoutCommit'; commit: string }
  | { type: 'renameBranch'; from: string; to: string }
  | { type: 'deleteBranch'; branch: string; force: boolean }
  | { type: 'deleteBranches'; branches: string[] }
  /** Gets new commits for a branch that isn’t checked out. */
  | { type: 'updateBranch'; branch: string }
  /** Gets what’s new in the project that a fork was made from. `push` also sends it to the fork. */
  | { type: 'updateFork'; from: string; branch: string; push: boolean }
  /** `upstream` is a remote branch such as origin/topic, or null for none. */
  | { type: 'setUpstream'; branch: string; upstream: string | null }
  /** `prefer` settles conflicts by itself, always with the same side. */
  | { type: 'merge'; source: string; strategy: MergeStrategy; prefer?: 'ours' | 'theirs'; along?: boolean }
  | { type: 'moveBranch'; commit: string; keep: KeepChanges }
  | { type: 'revert'; commit: string }
  /** Reverts several commits, the newest first. */
  | { type: 'revertCommits'; commits: string[] }
  /** Takes a file or folder out of every commit. `ignore` adds a rule so that it doesn’t come back. */
  | { type: 'removeFromHistory'; path: string; ignore: boolean }
  /** Makes the files the same as in `commit`, with a new commit. */
  | { type: 'goBack'; commit: string; message: string }
  | { type: 'cherryPick'; commit: string }
  /** Copies or, with `reverse`, takes back what `commit` changed in only some of its files. */
  | { type: 'pickFiles'; commit: string; paths: string[]; reverse: boolean; as: 'commit' | 'changes'; message: string }
  /** In any order. The oldest one gets copied first. */
  | { type: 'copyCommits'; commits: string[] }
  /** With `newer`, also changes the newer commits from the same person. `along` takes other branches with it, here and below. */
  | { type: 'changeAuthor'; commit: string; name: string; email: string; newer: boolean; along?: boolean }
  /** Rewrites every commit after `base`, or the whole branch when it’s null. Oldest first. */
  | { type: 'rebase'; base: string | null; items: RebaseItem[]; along?: boolean }
  /** Puts `paths` into a commit of their own, before the rest. Of the files in `lines`, only those lines. */
  | { type: 'splitCommit'; commit: string; paths: string[]; lines?: ChosenLines[]; first: string; second: string; along?: boolean }
  /** Turns `commit` and everything newer into a single commit. */
  | { type: 'combineCommits'; commit: string; message: string }
  /** Adds what’s staged to a commit that’s already there. Empty until one is chosen. */
  | { type: 'addToCommit'; commit: string; along?: boolean }
  /** Puts each staged change into the commit that last changed the same lines. `pushed` also allows commits on a remote. */
  | { type: 'spreadChanges'; pushed: boolean; along?: boolean }
  /** Moves `commit` and everything newer to a new branch. Empty until one is chosen. */
  | { type: 'moveCommits'; commit: string; name: string }
  /** `file` is one that was picked before. Commits keep their messages and authors. */
  | { type: 'applyPatch'; file: string; as: 'commits' | 'changes' }
  /** `pattern` is one of the choices for the path. Without `shared`, only this computer gets the rule. Folders end with a slash. */
  | { type: 'ignore'; path: string; pattern: string; shared: boolean }
  /** Looks past a commit when showing who changed a line. */
  | { type: 'skipInBlame'; commit: string }
  /** Stores every text file with the same line endings, and keeps it that way. */
  | { type: 'fixLineEndings' }
  /** Paths from the top of the project. Also for folders. */
  | { type: 'renameFile'; path: string; to: string }
  /** Whether a file can run as a program. */
  | { type: 'setRunnable'; path: string; runnable: boolean }
  /** Leaves changes to a tracked file out of commits, or lists them again. */
  | { type: 'keepToYourself'; path: string; keep: boolean }
  /** Gets files as they are in another commit. */
  | { type: 'takeVersion'; commit: string; paths: string[] }
  /** `untracked` includes new files. With `paths`, only those files, whether they’re new or not. */
  | { type: 'stash'; message: string; untracked: boolean; paths?: string[] }
  | { type: 'applyStash'; stash: string; keep: boolean }
  | { type: 'dropStash'; stash: string }
  /** Gets only these files out of a stash, which stays. */
  | { type: 'takeStashed'; stash: string; paths: string[] }
  /** Brings a stash back on a new branch, from the commit it was made on. */
  | { type: 'branchFromStash'; stash: string; name: string }
  /**
   * Work on single lines. `lines` counts through every line of the diff, starting at 0, and `diff` is
   * the ID of the diff they were chosen from.
   */
  | { type: 'stageLines'; path: string; diff: string; lines: number[] }
  | { type: 'unstageLines'; path: string; diff: string; lines: number[] }
  | { type: 'discardLines'; path: string; diff: string; lines: number[] }
  /** Looks for the commit that broke something, between `good` and the current commit. */
  | { type: 'bisectStart'; good: string }
  | { type: 'bisectMark'; answer: BisectAnswer }
  | { type: 'bisectReset' }
  /** Runs a command on each version to find out whether it works. */
  | { type: 'bisectRun'; command: string }
  /** Without a folder name, the planner chooses one. */
  | { type: 'addWorktree'; branch: string; create: boolean; folder: string }
  | { type: 'removeWorktree'; path: string }
  /** Gets the versions this project asks for, or the newest ones with `latest`. */
  | { type: 'updateSubmodules'; paths: string[]; latest: boolean }
  /** Without a folder, the planner names it after the address. */
  | { type: 'addSubmodule'; url: string; folder: string }
  | { type: 'removeSubmodule'; path: string }
  | { type: 'showFolders'; folders: string[] }
  | { type: 'showAllFolders' }
  | { type: 'trackLargeFiles'; pattern: string }
  | { type: 'untrackLargeFiles'; pattern: string }
  | { type: 'downloadLargeFiles' }
  | { type: 'addHook'; name: NewHook; command: string }
  | { type: 'toggleHook'; name: string; enabled: boolean }
  | { type: 'startSigning'; format: KeyFormat; key: string; everywhere: boolean }
  | { type: 'stopSigning' }
  /** Without a message, the tag is only a name. */
  | { type: 'createTag'; name: string; commit: string; message: string }
  /** `onRemote` is only there when the repository has a remote. */
  | { type: 'deleteTag'; tag: string; onRemote?: boolean }
  | { type: 'pushTag'; tag: string }
  /** With `onRemote`, the remote gets the new name and loses the old one. */
  | { type: 'renameTag'; tag: string; to: string; onRemote?: boolean }
  | { type: 'pushAllTags' }
  | { type: 'addRemote'; name: string; url: string }
  /** Changes the name, the address or both. */
  | { type: 'editRemote'; remote: string; name: string; url: string }
  | { type: 'removeRemote'; remote: string }
  /** Named with its remote, such as origin/topic. */
  | { type: 'deleteRemoteBranch'; branch: string }
  | { type: 'setIdentity'; name: string; email: string; everywhere: boolean }
  | { type: 'setPreference'; name: PreferenceName; enabled: boolean }
  /** Empty text removes the note. */
  | { type: 'setNote'; commit: string; text: string }
  | { type: 'pushNotes'; remote: string }
  | { type: 'getNotes'; remote: string }
  /** For a file that Git settled from memory: brings the conflict back. */
  | { type: 'forgetSolution'; path: string }
  | { type: 'forgetAllSolutions' }
  | { type: 'optimize' }
  | { type: 'deleteIgnored'; paths: string[] }
  | { type: 'resolve'; paths: string[]; side: 'ours' | 'theirs' }
  /** One choice for each place, in order. Places without one stay. `conflict` is the ID of the content they were chosen from. */
  | { type: 'resolvePlaces'; path: string; conflict: string; choices: (PlaceChoice | null)[] }
  /** Brings back files as they were before a recorded action. */
  | { type: 'restoreFiles'; entry: string; paths: string[] }
  | { type: 'fetch'; prune: boolean }
  /** For a shallow clone. With `branches`, also asks for branches that the clone left out. */
  | { type: 'getFullHistory'; branches: boolean }
  | { type: 'pull'; strategy: PullStrategy; along?: boolean }
  /** `which` is a number or a link, as someone typed it. */
  | { type: 'getPullRequest'; which: string; remote?: string }
  /** With `upTo`, newer commits stay on this computer. */
  | { type: 'push'; force: boolean; remote?: string; upTo?: string }
  | { type: 'continue' }
  | { type: 'skip' }
  | { type: 'abort' }
  | { type: 'undo' }
  | { type: 'redo' };

export type OperationType = OperationRequest['type'];

/**
 * routine: never previewed, trivially reversible or shown in place.
 * safe:    previewed for beginners.
 * caution: always previewed, changes history or could surprise.
 * danger:  always previewed, could lose work or affect other people.
 */
export type Risk = 'routine' | 'safe' | 'caution' | 'danger';

export interface PlanStep {
  /** Arguments passed to git, exactly as they run. */
  args: string[];
  /** The same command, quoted for reading and pasting into a terminal. */
  command: string;
  explanation: string;
}

export interface OperationPlan {
  title: string;
  /** One or two plain-language sentences about the outcome. */
  summary: string;
  steps: PlanStep[];
  risk: Risk;
  warnings: string[];
  /** Commits worth showing next to the plan, with a heading that says why. */
  commits?: { heading: string; items: CommitSummary[]; total: number };
  /** Files worth listing next to the plan, with a heading that says why. */
  files?: { heading: string; paths: string[] };
  /** What goes into each commit. */
  groups?: { heading: string; items: { title: string; detail: string; lines: string[] }[] };
  /** Branches built on these commits, which can come along. */
  stacked?: string[];
  /** The instructions Git gets for a rebase, oldest commit first. */
  todo?: string[];
  /** The lines Git gets as a patch. */
  patch?: string;
  patchHeading?: string;
  /** What a new file will contain. */
  content?: string;
  undo: { available: boolean; note: string };
  confirmLabel: string;
  /** Changes whenever the plan or the state it relies on changes. */
  fingerprint: string;
}

export type PlanResult =
  | { ok: true; plan: OperationPlan; needsConfirm: boolean }
  | { ok: false; problem: string; suggestion?: string };

export type OperationResult =
  /** `rewrote` has the latest commit from before and after, when the action replaced commits. */
  | { status: 'done'; message: string; undoable: boolean; rewrote?: { from: string; to: string } }
  | { status: 'conflicts'; message: string; files: string[] }
  | { status: 'changed'; plan: OperationPlan }
  /** `output` is what a check in the repository said, for the user to read. */
  | { status: 'failed'; message: string; suggestion?: string; details?: string; output?: string };
