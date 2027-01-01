import type { MenuTarget, ViewMenuAction } from './menu';
import type {
  Blame,
  CommitDetails,
  Comparison,
  Connection,
  ConflictFile,
  DeletedFiles,
  FileChange,
  FileDiff,
  FinishedBranches,
  FoundInFiles,
  Health,
  Identity,
  Person,
  LineRange,
  LineSide,
  LogPage,
  Mode,
  OlderCommits,
  EditableCommits,
  OperationRequest,
  OperationResult,
  PatchSource,
  ReleaseNotes,
  Rewrite,
  PlanResult,
  ProjectSetup,
  Recovery,
  RepoState,
  SearchKind,
  StashedFile,
  Whereabouts,
  WebsiteInfo,
  WebTarget,
  Activity,
  ActivityPeriod,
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
  /** Starts with the commits side by side. */
  commits?: boolean;
  /** Starts with the release notes. */
  notes?: boolean;
}

/** The version whose files a tab searches first, by its full name or ID. */
export interface SearchTarget {
  root: string;
  version: string;
}

/** What the webview shows. `none` covers a workspace without a repository. */
export type ViewState =
  | { status: 'loading' }
  | { status: 'none'; hasFolder: boolean }
  /** `canCheck` is true for a repository that Git can’t read, and not for a missing Git. */
  | { status: 'error'; message: string; suggestion?: string; canCheck?: boolean }
  | { status: 'ready'; repo: RepoState; mode: Mode; repositoryCount: number };

/** Requests the webview can make, as method name to [params, result]. */
export interface Methods {
  getState: [Record<string, never>, ViewState];
  /** With `refs`, only the history of these branches and tags, by their full names. */
  getLog: [{ limit: number; refs?: string[]; firstParent?: boolean }, LogPage];
  getCommit: [{ oid: string }, CommitDetails];
  /** The commits that have a note. */
  getNotedCommits: [Record<string, never>, string[]];
  /** Which branches and versions have a commit. */
  getWhereabouts: [{ oid: string }, Whereabouts];
  /** Looks through the whole history. A new search stops the one before it. */
  searchHistory: [{ kind: SearchKind; query: string }, LogPage];
  /** What happened over a while. A new choice stops the count before it. */
  getActivity: [{ period: ActivityPeriod; ref: string | null }, Activity];
  openActivity: [Record<string, never>, null];
  /** Finds text in the files of a version. */
  searchFiles: [{ version: string; query: string; matchCase: boolean; pattern: boolean }, FoundInFiles];
  getFileDiff: [{ path: string; side: LineSide }, FileDiff];
  /** What a commit changed in one file. */
  getCommitDiff: [{ commit: string; path: string }, FileDiff];
  /** The places in a file that still need a decision. */
  getConflict: [{ path: string }, ConflictFile];
  /** Without `whole`, only what the right side changed since they went separate ways. */
  /** Null when the user cancelled it. */
  checkProject: [Record<string, never>, Health | null];
  /** `download` also gets the history from every remote again. */
  repairProject: [{ download: boolean }, Health | null];
  /** Compares two versions of the same work commit by commit. `left` is the older one. */
  /** Without `left`, since the version before. */
  getReleaseNotes: [{ left: string | null; right: string }, ReleaseNotes];
  getRewrite: [{ left: string; right: string }, Rewrite];
  getComparison: [{ left: string; right: string; whole: boolean }, Comparison];
  getOlderCommits: [Record<string, never>, OlderCommits];
  getEditableCommits: [Record<string, never>, EditableCommits];
  getFinishedBranches: [Record<string, never>, FinishedBranches];
  /** The name and address that new commits get. */
  getIdentity: [Record<string, never>, Identity];
  /** Others who made commits lately, the most active first. */
  getPeople: [Record<string, never>, Person[]];
  /** Without a commit, the file as it is on disk. */
  getBlame: [{ path: string; commit: string | null; skip?: boolean }, Blame];
  /** What commit messages start from, when the project or the user has something for that. */
  getTemplate: [Record<string, never>, string | null];
  getLineHistory: [{ lines: LineRange }, LogPage];
  getStashedFiles: [{ stash: string }, StashedFile[]];
  /** Files that commits on this branch deleted. The query is a part of the name, or empty. */
  getDeletedFiles: [{ query: string }, DeletedFiles];
  getSetup: [Record<string, never>, ProjectSetup];
  /** Null when the user cancelled it. */
  testConnection: [{ remote: string }, Connection | null];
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
  /** Opens the tab that searches the files of a version. */
  openSearch: [{ version: string }, null];
  /** Opens a file as it was in a commit. */
  openVersion: [{ commit: string; path: string; line: number }, null];
  /** Compares a tag with the version before it. */
  openWhatsNew: [{ tag: string }, null];
  openCompare: [{ left: string; right: string; commits?: boolean }, null];
  /** Saves a patch where the user wants it. */
  savePatch: [{ source: PatchSource }, null];
  /** Saves the files of a commit as a zip file, where the user wants it. */
  saveArchive: [{ commit: string }, null];
  /** Copies the IDs of several commits, one per line. */
  copyIds: [{ commits: string[] }, null];
  /** Saves every branch and tag in one file, where the user wants it. */
  saveBackup: [Record<string, never>, null];
  /** Creates a project from such a file, and opens it. */
  openBackup: [Record<string, never>, null];
  /** Lets the user pick a patch, and then plans to apply it. */
  choosePatch: [Record<string, never>, null];
  openWorktree: [{ path: string }, null];
  openSetup: [Record<string, never>, null];
  getWebsite: [Record<string, never>, WebsiteInfo];
  openWebsite: [{ target: WebTarget }, null];
  copyLink: [{ target: WebTarget }, null];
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
  /** An entry was chosen in the menu that a right click opened in this view. */
  | { kind: 'menu'; action: ViewMenuAction; target: MenuTarget }
  /** Opens the list of actions in the sidebar. */
  | { kind: 'findAction' }
  /** Another view ran an action, so messages about earlier ones are out of date. */
  | { kind: 'acted' };
