import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { CommitSummary, EditableCommits, FileChange, OperationPlan, OperationRequest, OperationResult, RepoState } from '../../../src/shared/types';
import { OperationDialog } from '../components/OperationDialog';
import { type Notice, Notices } from '../components/Notices';
import { HostError } from './client';
import { useClient } from './host';

/** What a form lists to choose from. */
export interface FormLists {
  commits?: readonly CommitSummary[];
  files?: readonly FileChange[];
  /** How many older commits aren’t in the list. */
  more?: number;
  /** Names of remote branches. */
  upstreams?: readonly string[];
  remotes?: readonly string[];
  /** Names of your own branches. */
  branches?: readonly string[];
  /** Why no commit older than those in `commits` can be edited. */
  end?: Pick<EditableCommits, 'stop' | 'merge'>;
}

interface Operations {
  /** Starts an action: shows its form or preview when it needs one, otherwise runs it. */
  start(operation: OperationRequest, lists?: FormLists): Promise<OperationResult | null>;
  busy: boolean;
  /** Tells the user what went wrong. */
  report(error: unknown): void;
  /** Says why something can’t be done, which is no error. */
  explain(message: string, suggestion?: string): void;
}

const OperationsContext = createContext<Operations | null>(null);

export function useOperations(): Operations {
  const operations = useContext(OperationsContext);
  if (!operations) throw new Error('OperationsProvider is missing.');
  return operations;
}

const FORMS: ReadonlySet<OperationRequest['type']> = new Set([
  'createBranch',
  'renameBranch',
  'deleteBranches',
  'setUpstream',
  'updateFork',
  'copyCommits',
  'pickFiles',
  'revertCommits',
  'removeFromHistory',
  'renameFile',
  'getPullRequest',
  'bisectRun',
  'combineCommits',
  'goBack',
  'changeAuthor',
  'merge',
  'pull',
  'stash',
  'applyStash',
  'branchFromStash',
  'getFullHistory',
  'rebase',
  'splitCommit',
  'addToCommit',
  'spreadChanges',
  'moveCommits',
  'applyPatch',
  'ignore',
  'addWorktree',
  'addSubmodule',
  'trackLargeFiles',
  'addHook',
  'moveBranch',
  'createTag',
  'renameTag',
  'addRemote',
  'editRemote',
]);

/** Actions that have choices to make, so they always open the dialog. */
export function hasForm(operation: OperationRequest): boolean {
  if (operation.type === 'deleteTag') return operation.onRemote !== undefined;
  if (operation.type === 'bisectStart') return operation.good === '';
  return FORMS.has(operation.type);
}

interface OpenDialog {
  id: number;
  operation: OperationRequest;
  plan: OperationPlan | null;
  lists: FormLists;
  /** Set when the repository changed while the user was reading. */
  outdated: boolean;
  finish(result: OperationResult | null): void;
  /** Had the focus when the action was started, and gets it back. */
  opener: Element | null;
}

export function OperationsProvider({ repo, expert, children }: { repo: RepoState; expert: boolean; children: ReactNode }) {
  const client = useClient();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const dialogRef = useRef<OpenDialog | null>(null);
  dialogRef.current = dialog;
  const [running, setRunning] = useState(0);
  const [notices, setNotices] = useState<Notice[]>([]);
  const nextNotice = useRef(1);
  const nextDialog = useRef(1);
  const returnTo = useRef<Element | null>(null);

  const notify = useCallback((notice: Omit<Notice, 'id'>) => {
    // Only the newest matters. Older ones would describe a state that’s gone.
    setNotices([{ ...notice, id: nextNotice.current++ }]);
  }, []);

  const reportError = useCallback(
    (error: unknown) => {
      notify({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Something went wrong.',
        suggestion: error instanceof HostError ? error.suggestion : undefined,
      });
    },
    [notify],
  );

  const explain = useCallback((message: string, suggestion?: string) => notify({ tone: 'info', message, suggestion }), [notify]);

  const run = useCallback(
    async (operation: OperationRequest, plan: OperationPlan): Promise<OperationResult | null> => {
      setRunning((count) => count + 1);
      setNotices([]);
      try {
        const result = await client.request('execute', { operation, fingerprint: plan.fingerprint });
        if (result.status === 'done') {
          // Staging is visible in the lists, so a message would only be noise.
          const quiet = ['stage', 'unstage', 'stageLines', 'unstageLines'].includes(operation.type);
          if (!quiet) notify({ tone: 'success', message: result.message, canUndo: result.undoable, rewrote: result.rewrote });
        } else if (result.status === 'conflicts') {
          notify({ tone: 'warning', message: result.message });
        } else if (result.status === 'failed') {
          notify({
            tone: 'error',
            message: result.message,
            suggestion: result.suggestion,
            output: result.output,
            hasLog: result.details !== undefined,
          });
        }
        return result;
      } catch (error) {
        reportError(error);
        return null;
      } finally {
        setRunning((count) => count - 1);
      }
    },
    [client, notify, reportError],
  );

  const open = useCallback(
    (
      operation: OperationRequest,
      plan: OperationPlan | null,
      { outdated = false, lists = {}, opener = document.activeElement }: { outdated?: boolean; lists?: FormLists; opener?: Element | null } = {},
    ) => {
      // Never silently replace an active confirmation dialog under the user’s cursor/Enter key.
      if (dialogRef.current !== null) return Promise.resolve<OperationResult | null>(null);
      return new Promise<OperationResult | null>((finish) => {
        const entry: OpenDialog = { id: nextDialog.current++, operation, plan, lists, outdated, finish, opener };
        dialogRef.current = entry;
        setDialog(entry);
      });
    },
    [],
  );

  const start = useCallback(
    async (operation: OperationRequest, lists: FormLists = {}): Promise<OperationResult | null> => {
      // Looked up now, because buttons lose the focus while they’re off during planning.
      const opener = document.activeElement;
      if (hasForm(operation)) return open(operation, null, { lists, opener });
      setRunning((count) => count + 1);
      let planned: Awaited<ReturnType<typeof client.request<'plan'>>>;
      try {
        planned = await client.request('plan', { operation });
      } catch (error) {
        reportError(error);
        return null;
      } finally {
        setRunning((count) => count - 1);
      }
      if (!planned.ok) {
        returnTo.current = opener;
        notify({ tone: 'info', message: planned.problem, suggestion: planned.suggestion });
        return null;
      }
      if (planned.needsConfirm) return await open(operation, planned.plan, { opener });
      returnTo.current = opener;
      const result = await run(operation, planned.plan);
      return result?.status === 'changed' ? await open(operation, result.plan, { outdated: true, opener }) : result;
    },
    [client, notify, open, reportError, run],
  );

  // Its “Undo” would take back what the other view did, and not what the message says.
  useEffect(() => client.onActed(() => setNotices([])), [client]);
  useEffect(() => client.onOperation((operation) => void start(operation)), [client, start]);

  const confirm = async (operation: OperationRequest, plan: OperationPlan) => {
    const current = dialogRef.current;
    if (!current) return;
    const result = await run(operation, plan);
    if (result?.status === 'changed') {
      const updated = { ...current, operation, plan: result.plan, outdated: true };
      dialogRef.current = updated;
      setDialog(updated);
      return;
    }
    dialogRef.current = null;
    returnTo.current = current.opener;
    setDialog(null);
    current.finish(result);
  };

  // Once the dialog is gone and nothing runs, what opened it can take the focus again.
  useEffect(() => {
    if (dialog || running > 0 || !returnTo.current) return;
    const back = returnTo.current;
    returnTo.current = null;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost && back.isConnected && back instanceof HTMLElement) back.focus();
  }, [dialog, running]);

  const value = useMemo(() => ({ start, busy: running > 0, report: reportError, explain }), [start, running, reportError, explain]);
  return (
    <OperationsContext value={value}>
      {children}
      <Notices
        notices={notices}
        onDismiss={() => setNotices([])}
        onUndo={() => void start({ type: 'undo' })}
        onCompare={({ from, to }) => void client.request('openCompare', { left: from, right: to, commits: true }).catch(() => undefined)}
        onShowLog={() => void client.request('showLog', {}).catch(() => undefined)}
      />
      {dialog && (
        <OperationDialog
          key={dialog.id}
          operation={dialog.operation}
          form={hasForm(dialog.operation)}
          plan={dialog.plan}
          lists={dialog.lists}
          repo={repo}
          outdated={dialog.outdated}
          expert={expert}
          busy={running > 0}
          onConfirm={confirm}
          onCancel={() => {
            const current = dialogRef.current;
            dialogRef.current = null;
            returnTo.current = current?.opener ?? null;
            setDialog(null);
            current?.finish(null);
          }}
        />
      )}
    </OperationsContext>
  );
}
