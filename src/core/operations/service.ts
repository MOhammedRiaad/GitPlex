import type {
  Mode,
  OperationPlan,
  OperationRequest,
  OperationResult,
  PlanResult,
  RepoState,
  Risk,
} from '../../shared/types';
import { GitError } from '../git/errors';
import type { Repository } from '../git/repository';
import { captureMoment, type Moment } from '../undo/moment';
import {
  nextRedo,
  nextUndo,
  type RestorePoint,
  RestorePointStore,
  sameMoment,
  toUndoEntry,
} from '../undo/restorePoints';
import { applyReversal, prepareReversal, type Reversal } from '../undo/transition';
import { buildContext } from './context';
import { fingerprint, planOperation, type PlannedOperation } from './planner';

export type PreviewSetting = 'auto' | 'always' | 'risky';

export interface ServiceOptions {
  /** Untracked files above this many bytes are left out of restore points. */
  maxFileSize: () => number;
  now?: () => number;
}

const FILE_ACTIONS = new Set<OperationRequest['type']>(['stage', 'unstage', 'discard']);
/**
 * Makes a name such as “[a].txt” mean that file and not a pattern. Only for actions that name files,
 * because hooks inherit it and may use patterns of their own.
 */
const LITERAL_PATHS = { GIT_LITERAL_PATHSPECS: '1' };

type Prepared =
  | { ok: true; plan: OperationPlan; run: (signal?: AbortSignal) => Promise<OperationResult> }
  | { ok: false; problem: string; suggestion?: string };

/** Whether to show the plan and wait for a yes. */
export function needsConfirmation(risk: Risk, mode: Mode, preview: PreviewSetting): boolean {
  if (risk === 'routine') return false;
  if (risk !== 'safe') return true;
  return preview === 'always' || (preview === 'auto' && mode === 'beginner');
}

/** Plans actions, runs them one at a time, and records how to undo them. */
export class OperationService {
  readonly points: RestorePointStore;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly repo: Repository,
    private readonly options: ServiceOptions,
  ) {
    this.points = new RestorePointStore(repo, options.now);
  }

  async state(): Promise<RepoState> {
    const [status, refs, remotes, inProgress, points] = await Promise.all([
      this.repo.status(),
      this.repo.refs(),
      this.repo.remotes(),
      this.repo.inProgress(),
      this.points.list(),
    ]);
    return {
      root: this.repo.root,
      name: this.repo.name,
      ...status,
      refs,
      remotes,
      inProgress,
      undo: toUndoEntry(nextUndo(points)),
      redo: toUndoEntry(nextRedo(points)),
    };
  }

  async plan(request: OperationRequest, confirm: { mode: Mode; preview: PreviewSetting }): Promise<PlanResult> {
    const prepared = await this.exclusive(() => this.prepare(request));
    if (!prepared.ok) return prepared;
    return {
      ok: true,
      plan: prepared.plan,
      needsConfirm: needsConfirmation(prepared.plan.risk, confirm.mode, confirm.preview),
    };
  }

  /**
   * Runs an action the user agreed to. If the repository changed so that the plan is different now,
   * nothing runs and the new plan comes back instead.
   */
  execute(request: OperationRequest, expected: string, signal?: AbortSignal): Promise<OperationResult> {
    return this.exclusive(async () => {
      try {
        const prepared = await this.prepare(request);
        if (!prepared.ok) return failed(prepared.problem, prepared.suggestion);
        if (prepared.plan.fingerprint !== expected) return { status: 'changed', plan: prepared.plan };
        return await prepared.run(signal);
      } catch (error) {
        return describeFailure(error);
      }
    });
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action, action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async prepare(request: OperationRequest): Promise<Prepared> {
    if (request.type === 'undo' || request.type === 'redo') return this.prepareReversal(request.type);
    const state = await this.state();
    const context = await buildContext(this.repo, state, request, this.options.maxFileSize());
    const planned = planOperation(request, context);
    if (!planned.ok) return planned;
    const { operation } = planned;
    return {
      ok: true,
      plan: operation.plan,
      run: (signal) => this.runPlanned(request, operation, signal),
    };
  }

  private async runPlanned(
    request: OperationRequest,
    operation: PlannedOperation,
    signal?: AbortSignal,
  ): Promise<OperationResult> {
    const before = operation.restorePoint ? await this.capture() : null;
    let failure: unknown = null;
    try {
      for (const { args } of operation.plan.steps) {
        await this.repo.run(args, { signal, ...(FILE_ACTIONS.has(request.type) ? { env: LITERAL_PATHS } : {}) });
      }
    } catch (error) {
      failure = error;
    }

    let undoable = false;
    if (before) {
      const after = await this.capture();
      undoable = await this.record(request, operation.label, before, after);
    }
    if (failure === null) return { status: 'done', message: operation.doneMessage, undoable };

    const [{ conflicted }, inProgress] = await Promise.all([this.repo.status(), this.repo.inProgress()]);
    // A squash merge can conflict too, but Git doesn’t count it as in progress.
    if (conflicted.length > 0 && (inProgress !== null || request.type === 'merge')) {
      return {
        status: 'conflicts',
        message: 'Some files changed in both places. Choose what to keep in each one, then stage it.',
        files: conflicted.map((file) => file.path),
      };
    }
    return describeFailure(failure);
  }

  private capture(): Promise<Moment> {
    return captureMoment(this.repo, this.options.maxFileSize());
  }

  /** Stores what changed. Returns whether the Undo button can now reverse it. */
  private async record(request: OperationRequest, label: string, before: Moment, after: Moment): Promise<boolean> {
    if (sameMoment(before, after)) return false;

    const existing = await this.points.list();
    if (before.inProgress !== null) {
      const started = nextUndo(existing);
      const isOurs =
        started !== null &&
        started.after.inProgress === before.inProgress &&
        started.after.headOid === before.headOid &&
        started.after.headRef === before.headRef;
      if (isOurs && request.type === 'abort') {
        // Back to the start, so the action that began this has nothing left to undo.
        await this.points.save({ kind: 'snapshot', label, before, after, reverses: started.id, existing });
        return false;
      }
      if (isOurs && (request.type === 'continue' || request.type === 'commit')) {
        // Undo should reverse the whole merge or rebase, not only its last step.
        await this.points.extend(started, before.refs, after);
        return after.inProgress === null;
      }
    }

    const reversible = before.inProgress === null && before.indexTree !== null;
    await this.points.save({ kind: reversible ? 'operation' : 'snapshot', label, before, after, existing });
    return reversible;
  }

  private async prepareReversal(type: 'undo' | 'redo'): Promise<Prepared> {
    const points = await this.points.list();
    const point = type === 'undo' ? nextUndo(points) : nextRedo(points);
    if (!point) return { ok: false, problem: `There’s nothing to ${type}.` };
    const check = await prepareReversal(this.repo, point, await this.capture());
    if (!check.ok) return check;
    const { reversal } = check;
    if (type === 'redo' && reversal.edited.length > 0) {
      return {
        ok: false,
        problem: `You edited files that redo would replace: ${reversal.edited.join(', ')}.`,
        suggestion: 'Commit or discard those edits first.',
      };
    }
    return {
      ok: true,
      plan: await this.planReversal(type, reversal),
      run: () => (type === 'undo' ? this.undo(reversal) : this.redo(reversal)),
    };
  }

  private async planReversal(type: 'undo' | 'redo', { point, files, edited, now }: Reversal): Promise<OperationPlan> {
    const published = type === 'undo' && (await this.removesPublished(point));
    const paths = files.map((file) => file.path);
    const plan = {
      title: type === 'undo' ? 'Undo' : 'Redo',
      summary: type === 'undo' ? `Reverses this: ${point.label}` : `Does this again: ${point.label}`,
      steps: [],
      risk: (edited.length > 0 ? 'danger' : published ? 'caution' : 'safe') as Risk,
      warnings: [
        ...(edited.length > 0 ? [`You edited these files since, and undo replaces them: ${edited.join(', ')}.`] : []),
        ...(published
          ? ['Commits from this action are already on a remote. Undo only changes this computer, so your branch will be behind.']
          : []),
      ],
      ...(paths.length > 0 ? { files: { heading: 'Files that change', paths } } : {}),
      undo:
        type === 'redo'
          ? { available: true, note: 'You can undo it again.' }
          : now.inProgress
            ? { available: false, note: `Undo stops the ${now.inProgress}, and redo won’t bring it back.` }
            : { available: true, note: 'You can redo it afterwards.' },
      confirmLabel: type === 'undo' ? 'Undo' : 'Redo',
    };
    return { ...plan, fingerprint: fingerprint(plan, point.id, now.worktreeTree, now.indexTree) };
  }

  /** Whether undoing drops commits that a remote branch already has. */
  private async removesPublished(point: RestorePoint): Promise<boolean> {
    for (const { ref, before, after } of point.refs) {
      if (!ref.startsWith('refs/heads/') || before === null || after === null) continue;
      if ((await this.repo.isPublished(after)) && !(await this.repo.isAncestor(after, before))) return true;
    }
    return false;
  }

  private async undo(reversal: Reversal): Promise<OperationResult> {
    const { point, now } = reversal;
    await applyReversal(this.repo, reversal);
    await this.points.save({
      kind: now.inProgress === null ? 'undo' : 'snapshot',
      label: point.label,
      before: now,
      after: await this.capture(),
      reverses: point.id,
    });
    return { status: 'done', message: `Undid “${point.label}”.`, undoable: false };
  }

  private async redo(reversal: Reversal): Promise<OperationResult> {
    const { point } = reversal;
    await applyReversal(this.repo, reversal);
    // Without the undo, the action it reversed counts as done again.
    await this.points.remove([point.id]);
    return { status: 'done', message: `Redid “${point.label}”.`, undoable: true };
  }
}

function failed(message: string, suggestion?: string, details?: string): OperationResult {
  return { status: 'failed', message, ...(suggestion ? { suggestion } : {}), ...(details ? { details } : {}) };
}

function describeFailure(error: unknown): OperationResult {
  if (error instanceof GitError) return failed(error.message, error.suggestion, error.stderr || undefined);
  return failed(error instanceof Error ? error.message : 'Something went wrong.');
}
