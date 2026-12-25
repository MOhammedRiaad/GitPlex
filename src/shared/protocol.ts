import type {
  CommitDetails,
  FileChange,
  LogPage,
  Mode,
  OperationRequest,
  OperationResult,
  PlanResult,
  Recovery,
  RepoState,
} from './types';

export type DiffSide = 'staged' | 'unstaged' | 'conflicted';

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
  getRecovery: [Record<string, never>, Recovery];
  /** Files that can be brought back to how they were before a recorded action. */
  getRecoveryFiles: [{ entry: string }, FileChange[]];
  plan: [{ operation: OperationRequest }, PlanResult];
  execute: [{ operation: OperationRequest; fingerprint: string }, OperationResult];
  openDiff: [{ path: string; origPath?: string; side?: DiffSide; commit?: string }, null];
  openGraph: [Record<string, never>, null];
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
  | { kind: 'openOperation'; operation: OperationRequest };
