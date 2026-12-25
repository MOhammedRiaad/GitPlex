import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { CommitSummary, FileChange, OperationPlan, OperationRequest, OperationResult } from '../../../src/shared/types';
import { OperationDialog } from '../components/OperationDialog';
import { type Notice, Notices } from '../components/Notices';
import { HostError } from './client';
import { useClient } from './host';

/** What a form lists to choose from. */
export interface FormLists {
  commits?: readonly CommitSummary[];
  files?: readonly FileChange[];
}

interface Operations {
  /** Starts an action: shows its form or preview when it needs one, otherwise runs it. */
  start(operation: OperationRequest, lists?: FormLists): Promise<OperationResult | null>;
  busy: boolean;
  /** Tells the user what went wrong. */
  report(error: unknown): void;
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
  'merge',
  'pull',
  'stash',
  'applyStash',
  'rebase',
  'splitCommit',
  'addToCommit',
  'moveCommits',
  'applyPatch',
  'ignore',
  'addWorktree',
  'addSubmodule',
  'trackLargeFiles',
  'addHook',
  'moveBranch',
  'createTag',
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
  operation: OperationRequest;
  plan: OperationPlan | null;
  lists: FormLists;
  /** Set when the repository changed while the user was reading. */
  outdated: boolean;
  finish(result: OperationResult | null): void;
}

export function OperationsProvider({ expert, children }: { expert: boolean; children: ReactNode }) {
  const client = useClient();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [running, setRunning] = useState(0);
  const [notices, setNotices] = useState<Notice[]>([]);
  const nextNotice = useRef(1);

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

  const run = useCallback(
    async (operation: OperationRequest, plan: OperationPlan): Promise<OperationResult | null> => {
      setRunning((count) => count + 1);
      setNotices([]);
      try {
        const result = await client.request('execute', { operation, fingerprint: plan.fingerprint });
        if (result.status === 'done') {
          // Staging is visible in the lists, so a message would only be noise.
          const quiet = ['stage', 'unstage', 'stageLines', 'unstageLines'].includes(operation.type);
          if (!quiet) notify({ tone: 'success', message: result.message, canUndo: result.undoable });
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
      { outdated = false, lists = {} }: { outdated?: boolean; lists?: FormLists } = {},
    ) =>
      new Promise<OperationResult | null>((finish) => setDialog({ operation, plan, lists, outdated, finish })),
    [],
  );

  const start = useCallback(
    async (operation: OperationRequest, lists: FormLists = {}): Promise<OperationResult | null> => {
      if (hasForm(operation)) return open(operation, null, { lists });
      try {
        const planned = await client.request('plan', { operation });
        if (!planned.ok) {
          notify({ tone: 'info', message: planned.problem, suggestion: planned.suggestion });
          return null;
        }
        if (planned.needsConfirm) return await open(operation, planned.plan);
        const result = await run(operation, planned.plan);
        return result?.status === 'changed' ? await open(operation, result.plan, { outdated: true }) : result;
      } catch (error) {
        reportError(error);
        return null;
      }
    },
    [client, notify, open, reportError, run],
  );

  // Its “Undo” would take back what the other view did, and not what the message says.
  useEffect(() => client.onActed(() => setNotices([])), [client]);
  useEffect(() => client.onOperation((operation) => void start(operation)), [client, start]);

  const confirm = async (operation: OperationRequest, plan: OperationPlan) => {
    const current = dialog!;
    const result = await run(operation, plan);
    if (result?.status === 'changed') {
      setDialog({ ...current, operation, plan: result.plan, outdated: true });
      return;
    }
    setDialog(null);
    current.finish(result);
  };

  const value = useMemo(() => ({ start, busy: running > 0, report: reportError }), [start, running, reportError]);
  return (
    <OperationsContext value={value}>
      {children}
      <Notices
        notices={notices}
        onDismiss={() => setNotices([])}
        onUndo={() => void start({ type: 'undo' })}
        onShowLog={() => void client.request('showLog', {})}
      />
      {dialog && (
        <OperationDialog
          key={JSON.stringify(dialog.operation)}
          operation={dialog.operation}
          form={hasForm(dialog.operation)}
          plan={dialog.plan}
          lists={dialog.lists}
          outdated={dialog.outdated}
          expert={expert}
          busy={running > 0}
          onConfirm={confirm}
          onCancel={() => {
            setDialog(null);
            dialog.finish(null);
          }}
        />
      )}
    </OperationsContext>
  );
}
