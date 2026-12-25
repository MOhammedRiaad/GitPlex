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
  /** The upstream is configured but no longer exists. */
  upstreamGone: boolean;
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

export interface CommitDetails extends CommitSummary {
  body: string;
  files: FileChange[];
  /** True when at least one remote branch contains the commit. */
  published: boolean;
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

/** Names for the two sides of a conflict, so that nobody has to know what “ours” and “theirs” mean. */
export interface ConflictSides {
  ours: string;
  theirs: string;
  /** How far a rebase is, counting from 1. */
  step?: { current: number; total: number };
}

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
  /** Set while something is in progress or files have conflicts. */
  sides: ConflictSides | null;
  /** Newest first. */
  stashes: Stash[];
  undo: UndoEntry | null;
  redo: UndoEntry | null;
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
}

export interface Recovery {
  /** Newest first. */
  entries: RecoveryEntry[];
  /** Commits that no branch or tag holds anymore. Only the newest of each line. */
  lost: CommitSummary[];
}

export type RebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

export interface RebaseItem {
  commit: string;
  action: RebaseAction;
  /** The new message, for `reword`. */
  message?: string;
}

export type MergeStrategy = 'auto' | 'no-ff' | 'ff-only' | 'squash';
export type PullStrategy = 'merge' | 'rebase' | 'ff-only';

export type OperationRequest =
  | { type: 'stage'; paths: string[] }
  | { type: 'unstage'; paths: string[] }
  | { type: 'discard'; paths: string[] }
  | { type: 'commit'; message: string; amend: boolean; all: boolean }
  | { type: 'uncommit' }
  | { type: 'createBranch'; name: string; startPoint?: string; checkout: boolean }
  | { type: 'switchBranch'; branch: string }
  | { type: 'trackBranch'; remoteBranch: string }
  | { type: 'checkoutCommit'; commit: string }
  | { type: 'renameBranch'; from: string; to: string }
  | { type: 'deleteBranch'; branch: string; force: boolean }
  | { type: 'merge'; source: string; strategy: MergeStrategy }
  | { type: 'revert'; commit: string }
  | { type: 'cherryPick'; commit: string }
  /** Rewrites every commit after `base`, or the whole branch when it’s null. Oldest first. */
  | { type: 'rebase'; base: string | null; items: RebaseItem[] }
  | { type: 'stash'; message: string; untracked: boolean }
  | { type: 'applyStash'; stash: string; keep: boolean }
  | { type: 'dropStash'; stash: string }
  | { type: 'resolve'; paths: string[]; side: 'ours' | 'theirs' }
  /** Brings back files as they were before a recorded action. */
  | { type: 'restoreFiles'; entry: string; paths: string[] }
  | { type: 'fetch'; prune: boolean }
  | { type: 'pull'; strategy: PullStrategy }
  | { type: 'push'; force: boolean; remote?: string }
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
  /** The instructions Git gets for a rebase, oldest commit first. */
  todo?: string[];
  undo: { available: boolean; note: string };
  confirmLabel: string;
  /** Changes whenever the plan or the state it relies on changes. */
  fingerprint: string;
}

export type PlanResult =
  | { ok: true; plan: OperationPlan; needsConfirm: boolean }
  | { ok: false; problem: string; suggestion?: string };

export type OperationResult =
  | { status: 'done'; message: string; undoable: boolean }
  | { status: 'conflicts'; message: string; files: string[] }
  | { status: 'changed'; plan: OperationPlan }
  | { status: 'failed'; message: string; suggestion?: string; details?: string };
