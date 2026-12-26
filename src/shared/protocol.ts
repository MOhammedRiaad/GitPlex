import type {
  Blame,
  CommitDetails,
  Comparison,
  ConflictFile,
  DeletedFiles,
  FileChange,
  FileDiff,
  FinishedBranches,
  Identity,
  Person,
  LineRange,
  LineSide,
  LogPage,
  Mode,
  OlderCommits,
  OperationRequest,
  OperationResult,
  PatchSource,
  PlanResult,
  ProjectSetup,
  Recovery,
  RepoState,
  SearchKind,
  StashedFile,
} from './types';

export type DiffSide = 'staged' | 'unstaged' | 'conflicted';

/** Something to look at in the commit graph. */
export type GraphTarget = { commit: string } | { file: string } | { lines: LineRange };

/** The file whose lines a tab shows. */
export interface LinesTarget {
  root: string;
  path: string;
  side: LineSide;
}

/** The file whose authors a tab shows. */
export interface BlameTarget {
  root: string;
  path: string;
}

/** The file with conflicts that a tab shows. */
export interface ConflictTarget {
  root: string;
  path: string;
}

/** Two branches, tags or commits, by their full names or IDs. */
export interface CompareTarget {
  root: string;
  left: string;
  right: string;
}

/** What the webview shows. `none` covers a workspace without a repository. */
export type ViewState =
  | { status: 'loading' }
  | { status: 'none'; hasFolder: boolean }
  | { status: 'error'; message: string; suggestion?: string }
  | { status: 'ready'; repo: RepoState; mode: Mode; repositoryCount: number };

/** Requests the webview can make, as method name to [params, result]. */
export interface Methods {
  getState: [Record<string, never>, ViewState];
  getLog: [{ limit: number }, LogPage];
  getCommit: [{ oid: string }, CommitDetails];
  /** Looks through the whole history. A new search stops the one before it. */
  searchHistory: [{ kind: SearchKind; query: string }, LogPage];
  getFileDiff: [{ path: string; side: LineSide }, FileDiff];
  /** What a commit changed in one file. */
  getCommitDiff: [{ commit: string; path: string }, FileDiff];
  /** The places in a file that still need a decision. */
  getConflict: [{ path: string }, ConflictFile];
  /** Without `whole`, only what the right side changed since they went separate ways. */
  getComparison: [{ left: string; right: string; whole: boolean }, Comparison];
  getOlderCommits: [Record<string, never>, OlderCommits];
  getFinishedBranches: [Record<string, never>, FinishedBranches];
  /** The name and address that new commits get. */
  getIdentity: [Record<string, never>, Identity];
  /** Others who made commits lately, the most active first. */
  getPeople: [Record<string, never>, Person[]];
  /** Without a commit, the file as it is on disk. */
  getBlame: [{ path: string; commit: string | null }, Blame];
  getLineHistory: [{ lines: LineRange }, LogPage];
  getStashedFiles: [{ stash: string }, StashedFile[]];
  /** Files that commits on this branch deleted. The query is a part of the name, or empty. */
  getDeletedFiles: [{ query: string }, DeletedFiles];
  getSetup: [Record<string, never>, ProjectSetup];
  getRecovery: [Record<string, never>, Recovery];
  /** Files that can be brought back to how they were before a recorded action. */
  getRecoveryFiles: [{ entry: string }, FileChange[]];
  plan: [{ operation: OperationRequest }, PlanResult];
  execute: [{ operation: OperationRequest; fingerprint: string }, OperationResult];
  /** `from` is the commit to compare `commit` with. Without it, that’s the one before. */
  openDiff: [{ path: string; origPath?: string; side?: DiffSide; commit?: string; from?: string }, null];
  openGraph: [{ target?: GraphTarget }, null];
  openLines: [{ path: string; side: LineSide }, null];
  /** Shows a file with conflicts, to settle them place by place. */
  openConflict: [{ path: string }, null];
  openCompare: [{ left: string; right: string }, null];
  /** Saves a patch where the user wants it. */
  savePatch: [{ source: PatchSource }, null];
  /** Saves the files of a commit as a zip file, where the user wants it. */
  saveArchive: [{ commit: string }, null];
  /** Saves every branch and tag in one file, where the user wants it. */
  saveBackup: [Record<string, never>, null];
  /** Creates a project from such a file, and opens it. */
  openBackup: [Record<string, never>, null];
  /** Lets the user pick a patch, and then plans to apply it. */
  choosePatch: [Record<string, never>, null];
  openWorktree: [{ path: string }, null];
  openSetup: [Record<string, never>, null];
  /** Opens the folder of a submodule in its own window. */
  openSubmodule: [{ path: string }, null];
  /** Opens the file of a check in the editor. */
  openHook: [{ name: string }, null];
  setMode: [{ mode: Mode }, null];
  selectRepository: [Record<string, never>, null];
  initRepository: [Record<string, never>, null];
  cloneRepository: [Record<string, never>, null];
  showLog: [Record<string, never>, null];
}

export type MethodName = keyof Methods;
export type Params<M extends MethodName> = Methods[M][0];
export type Result<M extends MethodName> = Methods[M][1];

export type WebviewMessage = {
  [M in MethodName]: { kind: 'request'; id: number; method: M; params: Params<M> };
}[MethodName];

export type HostMessage =
  | { kind: 'response'; id: number; ok: true; result: unknown }
  | { kind: 'response'; id: number; ok: false; error: { message: string; suggestion?: string } }
  | { kind: 'state'; state: ViewState }
  | { kind: 'openOperation'; operation: OperationRequest }
  | { kind: 'show'; target: GraphTarget }
  /** Another view ran an action, so messages about earlier ones are out of date. */
  | { kind: 'acted' };
