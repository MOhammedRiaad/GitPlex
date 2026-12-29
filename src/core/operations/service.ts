import { chmod, lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import type {
  Blame,
  CommitSummary,
  ConflictFile,
  ConflictSides,
  FileChange,
  FileDiff,
  Health,
  InProgressKind,
  LineRange,
  LineSide,
  LogPage,
  Mode,
  OperationPlan,
  OperationRequest,
  OperationResult,
  PatchSource,
  PlanResult,
  ProjectSetup,
  Recovery,
  Ref,
  RepoState,
  Risk,
} from '../../shared/types';
import { readBlame, readLineHistory } from '../git/blame';
import { readBisectState } from '../git/bisect';
import { CheckStopped, plainText, runCheck } from '../git/checkCommand';
import { readSetup } from '../git/setup';
import { GitError } from '../git/errors';
import { readConflict, toConflictFile } from '../git/conflictFile';
import { readCommitPatch, readPatch, toFileDiff } from '../git/filePatch';
import type { Repository } from '../git/repository';
import { bringBack, putAside, type Return, waitingAside } from '../git/aside';
import { describeKept } from '../git/kept';
import { changeHook, readHooks } from '../git/hooks';
import { missingSubmodules } from '../git/submodules';
import { ABSENT, diffTrees, SUBMODULE } from '../git/trees';
import { readWorktrees } from '../git/worktrees';
import { readHealth } from '../git/health';
import { repairProject } from '../git/repair';
import { hasPatchCommits, type PatchFile, readPatchFile, writePatch } from '../git/patchFiles';
import { removeFromHistory } from '../git/pastFile';
import { spreadChanges } from '../git/spread';
import { resolveContained } from '../git/safePath';
import { captureMoment, type Moment } from '../undo/moment';
import { INCOMING_NOTES_REF } from '../git/notes';
import { forgetAllSolutions, forgetSolutions, readSettled } from '../git/rerere';
import {
  nextRedo,
  nextUndo,
  notUndone,
  type RestorePoint,
  RestorePointStore,
  sameMoment,
  toUndoEntry,
} from '../undo/restorePoints';
import { applyReversal, prepareReversal, resetIndex, type Reversal } from '../undo/transition';
import { buildContext, type PlanContext } from './context';
import { canTakeAlong } from './takeAlong';
import { planOperation } from './planner';
import { fingerprint, type PlannedOperation, shorten } from './planning';
import { rejectedTags } from './planTags';
import { discardScript, hasActiveScript, prepareScript, scriptEnvironment } from './rebaseScript';

export type PreviewSetting = 'auto' | 'always' | 'risky';

export interface ServiceOptions {
  /** Untracked files above this many bytes are left out of restore points. */
  maxFileSize: () => number;
  now?: () => number;
}

const FILE_ACTIONS = new Set<OperationRequest['type']>([
  'stage',
  'unstage',
  'discard',
  'resolve',
  'resolvePlaces',
  'restoreFiles',
  'takeVersion',
  'takeStashed',
  'deleteIgnored',
  'ignore',
  'renameFile',
  'setRunnable',
  'forgetSolution',
]);
/**
 * Makes a name such as “[a].txt” mean that file and not a pattern. Only for actions that name files,
 * because hooks inherit it and may use patterns of their own.
 */
const LITERAL_PATHS = { GIT_LITERAL_PATHSPECS: '1' };
/** The same, but only for those of their commands that name files. */
const PARTLY_FILE_ACTIONS = new Set<OperationRequest['type']>(['stash', 'splitCommit', 'pickFiles']);

/** Actions that can build commits again. */
const REWRITING = new Set<OperationRequest['type']>(['rebase', 'merge', 'pull', 'changeAuthor', 'splitCommit', 'addToCommit', 'spreadChanges', 'combineCommits', 'removeFromHistory', 'continue', 'skip']);

type Prepared =
  | { ok: true; plan: OperationPlan; run: (signal?: AbortSignal) => Promise<OperationResult> }
  | { ok: false; problem: string; suggestion?: string };

/** Enough to see what went wrong. The log has the rest. */
const MAX_OUTPUT = 4000;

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
  /** Patches that the user picked. Messages from the interface can’t name any other file. */
  private readonly picked = new Set<string>();

  constructor(
    private readonly repo: Repository,
    private readonly options: ServiceOptions,
  ) {
    this.points = new RestorePointStore(repo, options.now);
  }

  async state(): Promise<RepoState> {
    const [status, { refs, notes }, remotes, inProgress, stashes, bisect, worktrees, sparse, shallow, missing, points, kept, stopped] = await Promise.all([
      this.repo.status(),
      this.repo.refsAndNotes(),
      this.repo.remotes(),
      this.repo.inProgress(),
      this.repo.stashes(),
      readBisectState(this.repo),
      readWorktrees(this.repo),
      this.repo.sparse(),
      this.repo.shallow(),
      // In the middle of a merge, the list of them can have conflict markers in it.
      missingSubmodules(this.repo).catch(() => []),
      this.points.list(),
      this.repo.kept(),
      this.repo.stoppedAt(),
    ]);
    const damaged = status.head.oid === null ? await this.repo.damagedBranch() : null;
    if (damaged) status.head.branch = damaged;
    // Only a hint, so never fail because of it.
    const [replaced, dropped, settled] = await Promise.all([
      this.repo.replaced(status.head, refs).catch(() => 0),
      this.repo.dropped(status.head, refs).catch(() => 0),
      readSettled(this.repo, status.conflicted).catch(() => []),
    ]);
    return {
      root: this.repo.root,
      name: this.repo.name,
      ...status,
      ...(replaced + dropped > 0 ? { head: { ...status.head, ...(replaced > 0 ? { replaced } : {}), ...(dropped > 0 ? { dropped } : {}) } } : {}),
      refs,
      remotes,
      inProgress,
      sides: inProgress || status.conflicted.length > 0 ? await this.sides(inProgress, status.head.branch, refs) : null,
      ...(inProgress === 'rebase' && stopped ? { editing: { subject: (await this.repo.find(stopped))?.subject ?? '', moved: status.head.oid !== stopped } } : {}),
      ...(inProgress && stashes.length > 0 && (await waitingAside(this.repo)) ? { aside: true } : {}),
      stashes: stashes.map(({ oid, name, branch, date }) => ({ oid, name, branch, date })),
      bisect,
      worktrees,
      sparse,
      shallow,
      kept,
      missingSubmodules: missing,
      undo: toUndoEntry(nextUndo(points)),
      redo: toUndoEntry(nextRedo(points)),
      ...(damaged ? { damaged: true } : {}),
      ...(notes ? { notes } : {}),
      ...(settled.length > 0 ? { remembered: settled.map((file) => file.path) } : {}),
    };
  }

  /** Names for the two versions of a conflicted file. */
  private async sides(kind: InProgressKind | null, branch: string | null, refs: Ref[]): Promise<ConflictSides> {
    const here = branch ?? 'your version';
    if (kind === null) return { ours: here, theirs: 'the incoming changes' };
    const heads = { merge: 'MERGE_HEAD', rebase: 'REBASE_HEAD', 'cherry-pick': 'CHERRY_PICK_HEAD', revert: 'REVERT_HEAD' };
    const [commit, step] = await Promise.all([
      this.repo.find(heads[kind]),
      kind === 'rebase' ? this.repo.rebaseStep() : null,
    ]);
    const name = commit ? `“${shorten(commit.subject)}”` : 'the other version';
    switch (kind) {
      case 'merge':
        return { ours: here, theirs: refs.find((ref) => ref.kind !== 'tag' && ref.oid === commit?.oid)?.name ?? name };
      case 'rebase':
        // Git builds on top of the new base, so “ours” isn’t the user’s own commit here.
        return { ours: 'the earlier commits', theirs: name, ...(step ? { step } : {}) };
      case 'cherry-pick':
        return { ours: here, theirs: name };
      case 'revert':
        return { ours: here, theirs: `the version before ${name}` };
    }
  }

  /** The changes in one file, to choose lines from. */
  async fileDiff(path: string, side: LineSide): Promise<FileDiff> {
    const status = await this.repo.status();
    return toFileDiff(await readPatch(this.repo, status[side].find((file) => file.path === path), side));
  }

  /** What a commit changed in one file, to choose lines from. */
  async commitDiff(commit: string, path: string): Promise<FileDiff> {
    const { files } = await this.repo.commit(commit);
    return toFileDiff(await readCommitPatch(this.repo, commit, files.find((file) => file.path === path)));
  }

  /** The places in a file that still need a decision. */
  async conflict(path: string): Promise<ConflictFile> {
    const { conflicted } = await this.repo.status();
    return toConflictFile((await readConflict(this.repo, conflicted.find((file) => file.path === path))).result);
  }

  /** Who changed each line of a file, as it is on disk or in a commit. */
  blame(path: string, commit: string | null, skip?: boolean): Promise<Blame> {
    return readBlame(this.repo, path, commit, skip);
  }

  lineHistory(range: LineRange, limit: number): Promise<LogPage> {
    return readLineHistory(this.repo, range, limit);
  }

  /** Changes or commits as a file for someone else. */
  patch(source: PatchSource): Promise<PatchFile> {
    return writePatch(this.repo, source);
  }

  /** The action that adds a patch, as commits if it has any. */
  async patchRequest(file: string): Promise<OperationRequest> {
    this.picked.add(file);
    if (this.picked.size > 50) {
      const oldest = this.picked.values().next().value;
      if (oldest !== undefined) this.picked.delete(oldest);
    }
    const hasCommits = await hasPatchCommits(file);
    return { type: 'applyPatch', file, as: hasCommits ? 'commits' : 'changes' };
  }

  setup(): Promise<ProjectSetup> {
    return readSetup(this.repo);
  }

  /** Everything that can still be brought back. */
  async recovery(): Promise<Recovery> {
    const [points, stashes] = await Promise.all([this.points.list(), this.repo.stashes()]);
    const active = new Set(notUndone(points));
    const lost = await this.repo.lostCommits(stashes.map((stash) => stash.oid));
    return {
      entries: points
        .map((point) => ({
          ...toUndoEntry(point)!,
          label: point.kind === 'undo' ? `Undo ${point.label}` : point.label,
          undone: !active.has(point),
          branch: point.before.headRef?.replace(/^refs\/heads\//, '') ?? null,
          commit: point.before.headOid,
          after: point.after.headOid,
        }))
        .reverse(),
      lost: newestOfEachLine(lost),
    };
  }

  /** Files that differ from how they were before a recorded action, because of that action. */
  async recoveryFiles(entry: string): Promise<FileChange[]> {
    return (await this.findRecovery(entry))?.files ?? [];
  }

  private async findRecovery(entry: string): Promise<PlanContext['recovery']> {
    const point = (await this.points.list()).find(({ id }) => id === entry);
    if (!point) return null;
    const { beforeWorktree: tree, afterWorktree } = point.trees;
    const [changes, hidden] = await Promise.all([diffTrees(this.repo, afterWorktree, tree), this.repo.hidden()]);
    const files = changes
      .filter(({ path, mode }) => mode !== ABSENT && mode !== SUBMODULE && !hidden.has(path))
      .map(({ path, oldMode }): FileChange => ({ path, kind: oldMode === ABSENT ? 'deleted' : 'modified' }));
    return { label: point.label, tree, files };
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

  /** Looks for damage in the data that Git keeps. */
  check(signal?: AbortSignal): Promise<Health> {
    return readHealth(this.repo, signal);
  }

  /** Repairs it. Undo needs an intact history, so this isn’t an action like the others, and it never deletes anything. */
  repair(options: { download: boolean }, signal?: AbortSignal): Promise<Health> {
    return this.exclusive(() => repairProject(this.repo, options, signal));
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action, action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async prepare(request: OperationRequest): Promise<Prepared> {
    if (request.type === 'undo' || request.type === 'redo') return this.prepareReversal(request.type);
    const state = await this.state();
    const patch = request.type === 'applyPatch' && this.picked.has(request.file) ? await readPatchFile(this.repo, request.file) : null;
    const context = await buildContext(this.repo, state, request, this.options.maxFileSize(), { patch });
    if (request.type === 'restoreFiles') context.recovery = await this.findRecovery(request.entry);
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
    const skip = operation.skipCapture ?? [];
    const before = operation.restorePoint ? await this.capture({ also: operation.alsoCapture ?? [], skip }) : null;
    let failure: unknown = null;
    let message = operation.doneMessage;
    try {
      const { rebuild, spread, check } = operation;
      // Building the history can fail or be cancelled, and then this shouldn’t have changed either.
      if (rebuild) await removeFromHistory(this.repo, rebuild, signal);
      if (spread) await spreadChanges(this.repo, spread.rebuild, spread.refs, signal);
      if (operation.writes) await this.write(operation.writes);
      if (operation.forgets) await forgetSolutions(this.repo, operation.forgets);
      if (operation.forgetsAll) await forgetAllSolutions(this.repo);
      const { steps } = operation.plan;
      if (operation.aside === 'new') await putAside(this.repo, steps[0]!.args, signal);
      // The last step depends on how the others end, so it doesn’t belong to them.
      const actions = operation.aside ? steps.slice(operation.aside === 'new' ? 1 : 0, -1) : steps;
      const env = await this.environment(request, operation);
      const { okCodes } = operation;
      // These commands take files for edited that were only saved again, or that a merge has just written.
      if (operation.plan.steps.some(({ args }) => (args[0] === 'reset' && args.includes('--keep')) || (args[0] === 'apply' && args.includes('--3way')))) {
        await this.repo.run(['update-index', '-q', '--refresh'], { okCodes: [0, 1] });
      }
      if (check) message = await runCheck(this.repo, check, signal);
      for (const { args } of rebuild || spread || check ? [] : actions) {
        if (operation.script && args[0] === 'rebase' && args.includes('--interactive')) await prepareScript(this.repo, operation.script);
        const literal = PARTLY_FILE_ACTIONS.has(request.type) && args.includes('--') ? LITERAL_PATHS : {};
        // A lone dash, or --stdin, is where Git reads from here.
        const stdin = args.includes('-') || args.includes('--stdin') ? operation.input : undefined;
        // Nothing of it may still run when the changes come back.
        await this.repo
          .run(args, { signal, env: { ...env, ...literal }, stdin, okCodes, wholeTree: operation.aside !== undefined })
          .catch((error: unknown) => {
            // There’s nothing to stop when the watcher never started.
            const stopped = args.includes('fsmonitor--daemon') && error instanceof GitError && /is not running/.test(error.stderr);
            if (!stopped) throw error;
          });
      }
      // “force” only means that a missing file is fine. Folders are never in this list.
      for (const path of operation.deletes ?? []) {
        const check = await resolveContained(this.repo.root, path);
        if (!check.inside) throw new Error(`Refusing to delete “${path}” outside the repository.`);
        await rm(check.path, { force: true });
      }
      if (operation.marks) await this.mark(operation.marks);
      if (operation.hook) {
        const hooks = await readHooks(this.repo);
        if (hooks.shared) throw new Error('This project keeps its checks in a shared folder.');
        await changeHook(hooks.folder, operation.hook);
      }
    } catch (error) {
      failure = error;
    } finally {
      if (operation.script) await discardScript(this.repo);
    }

    if (failure !== null && ['copyCommits', 'revert', 'revertCommits', 'continue', 'skip'].includes(request.type)) {
      failure = await this.carryOn(request, failure, signal);
    }
    // The change can already be here in other words, which only shows after Git compared it.
    if (request.type === 'pickFiles' && failure instanceof GitError && failure.kind === 'nothing-to-commit') failure = null;
    if (failure !== null && before) {
      await this.cleanUp(request, operation, before).catch(() => undefined);
    }
    // Also when it failed or was cancelled, because then everything should be as before.
    const own: Return = operation.aside ? await bringBack(this.repo).catch(() => 'stuck' as const) : 'nothing';
    let undoable = false;
    let unchanged = false;
    if (before) {
      try {
        const after = await this.capture({ before, stays: operation.staysOnDisk ?? [], skip });
        undoable = await this.record(request, operation.label, before, after);
        unchanged = failure === null && ['applyPatch', 'copyCommits', 'pickFiles', 'revert', 'revertCommits', 'getNotes'].includes(request.type) && sameMoment(before, after);
      } catch {
        // The action already ran, so don’t report it as failed. But say that undo doesn’t cover it.
        message += ' GitPlex couldn’t save a restore point for it, so you can’t undo this.';
      }
    }
    if (unchanged) {
      const reason =
        request.type === 'getNotes'
          ? 'You already have all those notes'
          : request.type.startsWith('revert') || (request.type === 'pickFiles' && request.reverse)
            ? 'These changes are already gone'
            : 'You already have these changes';
      return { status: 'done', message: `${reason}, so nothing is different.`, undoable };
    }
    if (own === 'stuck' || own === 'conflicts') return this.describeReturn(own, failure === null ? message : null, failure);
    if (failure === null) {
      const stopped = ['rebase', 'continue', 'skip'].includes(request.type) ? await this.repo.stoppedAt() : null;
      if (!stopped) {
        const rewrote = undoable ? await this.rewrote(request).catch(() => null) : null;
        return { status: 'done', message, undoable, ...(rewrote ? { rewrote } : {}) };
      }
      const subject = shorten((await this.repo.find(stopped))?.subject || '(no message)');
      return { status: 'done', message: `Stopped at “${subject}”. Change your files, then continue in the sidebar.`, undoable: false };
    }

    const [{ conflicted }, inProgress] = await Promise.all([this.repo.status(), this.repo.inProgress()]);
    // Squash merges and stashes can conflict too, but Git doesn’t count them as in progress.
    if (conflicted.length > 0 && (inProgress !== null || ['merge', 'applyStash', 'applyPatch', 'pickFiles'].includes(request.type))) {
      return {
        status: 'conflicts',
        message: `Some files changed in both places. Choose what to keep in each one.${own === 'waiting' ? ' Your other changes come back when you finish or abort.' : ''}`,
        files: conflicted.map((file) => file.path),
      };
    }
    const replanned = operation.aside ? null : await this.planAlong(request, failure);
    if (replanned) return { status: 'changed', plan: replanned };
    return (await this.stoppedAtFork(request, failure)) ?? (await this.stoppedByHook(request, failure)) ?? describeTags(request, failure) ?? describeEmptyHalf(request, failure) ??
      describeAdding(request, failure) ?? describePatch(request, failure) ??
      (request.type === 'pickFiles' && request.as === 'commit' ? await this.describePart(failure) : null) ??
      describeUpdating(request, failure) ?? describeNotes(request, failure) ?? describeRenamedTag(request, failure) ?? describePullRequest(request, failure) ?? (await this.stoppedByKept(failure)) ?? describeCheck(failure) ?? describeFailure(failure);
  }

  /** The branch before and after the last action, when that replaced commits. */
  private async rewrote(request: OperationRequest): Promise<{ from: string; to: string } | null> {
    // Moving a branch is about other commits, and a corrected message is nothing to look up.
    if (!REWRITING.has(request.type)) return null;
    const point = nextUndo(await this.points.list());
    if (!point) return null;
    const { headOid: from, headRef } = point.before;
    const { headOid: to } = point.after;
    if (!from || !to || from === to || headRef !== point.after.headRef) return null;
    const [added, removed] = await Promise.all([this.repo.isAncestor(from, to), this.repo.isAncestor(to, from)]);
    return added || removed ? null : { from, to };
  }

  /** The user’s own changes didn’t come back as they were. */
  private async describeReturn(own: 'stuck' | 'conflicts', message: string | null, failure: unknown): Promise<OperationResult> {
    const { conflicted } = await this.repo.status();
    if (own === 'conflicts') {
      return {
        status: 'conflicts',
        message: `${message ? `${message} ` : ''}Your own changes overlap with this version. Choose what to keep in each file. The stash keeps a copy of your changes until you delete it.`,
        files: conflicted.map((file) => file.path),
      };
    }
    return failed(
      `${message ? `${message} But your` : 'This didn’t work, and your'} other changes are still put aside, because Git couldn’t bring them back here.`,
      'They’re safe under “Stashes”. Bring them back from there when you’re ready.',
      failure instanceof GitError ? failure.stderr : undefined,
    );
  }

  /** A pull can find commits that nobody knew of when it was planned. Then there’s a new plan that takes changes along. */
  private async planAlong(request: OperationRequest, error: unknown): Promise<OperationPlan | null> {
    if (!canTakeAlong(request) || !(error instanceof GitError) || error.kind !== 'would-overwrite') return null;
    if ((await this.repo.inProgress()) !== null) return null;
    const again = await this.prepare(request);
    return again.ok && again.plan.steps[0]?.args[0] === 'stash' ? again.plan : null;
  }

  /**
   * Git before 2.45 stops a series of copies at a commit that changes nothing here, and every version does
   * for reverts, so skip those. When a
   * commit can’t even start, for example because of a new file in the way, a new series goes back to the
   * beginning. Returns what’s left to report.
   */
  private async carryOn(request: OperationRequest, error: unknown, signal?: AbortSignal): Promise<unknown> {
    let failure = error;
    while (failure instanceof GitError && failure.kind !== 'cancelled') {
      const [{ conflicted, staged }, inProgress] = await Promise.all([this.repo.status(), this.repo.inProgress()]);
      // On its own, a revert with nothing to do just ends.
      const reverts = request.type === 'revert' || request.type === 'revertCommits';
      if (reverts && inProgress === null && failure.kind === 'nothing-to-commit') return null;
      if ((inProgress !== 'cherry-pick' && inProgress !== 'revert') || conflicted.length + staged.length > 0) return failure;
      // A revert that has nothing to do looks the same as one that can’t start, except for what Git says.
      const isEmpty = inProgress === 'revert' ? failure.kind === 'nothing-to-commit' : (await this.repo.resolve('CHERRY_PICK_HEAD')) !== null;
      if (!isEmpty) {
        if (request.type === 'copyCommits' || request.type === 'revertCommits') await this.repo.run([inProgress, '--abort']);
        return failure;
      }
      failure = await this.repo.run([inProgress, '--skip'], { signal }).then(
        () => null,
        (next: unknown) => next,
      );
    }
    return failure;
  }

  /** Takes back what the first steps of a failed action did, where they’d leave the user in a strange place. */
  private async cleanUp(request: OperationRequest, operation: PlannedOperation, before: Moment): Promise<void> {
    if (operation.rollback && before.inProgress === null && ((await this.repo.inProgress()) !== null || (await this.repo.applying()))) {
      for (const args of operation.rollback) await this.repo.run(args);
    }
    if (request.type === 'renameFile' && operation.plan.steps.length > 1) {
      const [first] = operation.plan.steps;
      const [from, between] = first!.args.slice(-2);
      await this.repo.run(['mv', '--', between!, from!], { env: LITERAL_PATHS });
    }
    if (request.type === 'renameTag') await this.keepOneName(operation);
    // The copy from the remote mustn’t stay behind.
    if (request.type === 'getNotes') await this.repo.run(['update-ref', '-d', INCOMING_NOTES_REF]);
    const { returnTo } = operation;
    if (returnTo && (await this.repo.resolve('HEAD')) !== returnTo) await this.repo.run(['reset', '--quiet', '--soft', returnTo]);
    if (before.indexTree === null) return;
    // The files are those of the older commit by now. First take that commit as the base, so that Git
    // sees which files to put back, and leaves edits in the others alone.
    if (request.type === 'goBack' && (await this.repo.run(['write-tree'])).stdout.trim() !== before.indexTree) {
      await this.repo.run(['reset', '--quiet', '--soft', request.commit]);
      await this.repo.run(['update-index', '-q', '--refresh'], { okCodes: [0, 1] });
      await this.repo.run(['reset', '--quiet', '--keep', before.headOid!]);
    }
    // Otherwise everything stays staged, and the next commit would leave out what gets fixed in the meantime.
    const stagedAll = request.type === 'commit' && request.all;
    // Stashing some files unstages the others for a moment.
    const unstaged = request.type === 'stash' && (await this.repo.stashes())[0]?.oid === before.stashes[0]?.oid;
    if (stagedAll || unstaged || request.type === 'removeFromHistory') await resetIndex(this.repo, before.indexTree);
  }

  /** When a renaming stops halfway, the tag has one name again and not two or none. */
  private async keepOneName(operation: PlannedOperation): Promise<void> {
    const updates = operation.plan.steps.map((step) => step.args).filter((args) => args[0] === 'update-ref');
    const [, newRef, next] = updates.find((args) => args[1] !== '-d')!;
    const [, , oldRef, old] = updates.find((args) => args[1] === '-d')!;
    const read = async (ref: string) =>
      (await this.repo.run(['rev-parse', '--verify', '--quiet', ref], { okCodes: [0, 1] })).stdout.trim();
    const [here, before] = [await read(newRef!), await read(oldRef!)];
    if (before && here === next) await this.repo.run(['update-ref', '-d', newRef!, next!]);
    else if (!before && !here) await this.repo.run(['update-ref', oldRef!, old!, '0'.repeat(old!.length)]);
  }

  /** The push comes last, so everything else worked by then. */
  private async stoppedAtFork(request: OperationRequest, error: unknown): Promise<OperationResult | null> {
    if (request.type !== 'updateFork' || !request.push || !(error instanceof GitError) || !error.args.includes('push') || error.args.includes('stash')) return null;
    const result = (await this.stoppedByHook({ type: 'push', force: false }, error)) ?? describeFailure(error);
    if (result.status !== 'failed') return result;
    const rejected = error.kind === 'non-fast-forward';
    return {
      ...result,
      message: `“${request.branch}” is up to date on this computer, but it didn’t get to your fork. ${rejected ? 'The fork has commits that the original project doesn’t.' : result.message}`,
      ...(rejected ? { suggestion: 'Look at them in the commit graph. If you don’t need them, switch to the branch and force push.' } : {}),
    };
  }

  /** What a check said when it stopped an action. Git only passes on its output, without a reason. */
  private async stoppedByHook(request: OperationRequest, error: unknown): Promise<OperationResult | null> {
    const pushes = ['push', 'pushTag', 'pushAllTags', 'deleteTag', 'deleteRemoteBranch', 'pushNotes'].includes(request.type) ||
      (request.type === 'renameTag' && error instanceof GitError && error.args.includes('push'));
    if (!['commit', 'addToCommit'].includes(request.type) && !pushes) return null;
    const names = pushes ? ['pre-push'] : ['pre-commit', 'prepare-commit-msg', 'commit-msg'];
    if (!(error instanceof GitError) || !['unknown', 'hook'].includes(error.kind)) return null;
    const { items } = await readHooks(this.repo);
    if (!items.some((hook) => hook.enabled && names.includes(hook.name))) return null;
    const output = plainText(error.stderr).trim().slice(-MAX_OUTPUT);
    return {
      status: 'failed',
      message: `A check in this project stopped the ${pushes ? 'push' : 'commit'}.`,
      suggestion: output ? 'This is what it said. Fix that, then try again.' : 'It didn’t say why.',
      details: error.stderr,
      ...(output ? { output } : {}),
    };
  }

  /** The files are changed and staged by then, and that shouldn’t come as a surprise. */
  private async describePart(error: unknown): Promise<OperationResult | null> {
    if (!(error instanceof GitError) || (await this.repo.status()).staged.length === 0) return null;
    const result = describeFailure(error);
    return result.status === 'failed' ? { ...result, message: `${result.message} The changes are staged, so you can still commit them.` } : result;
  }

  /** Git says that there are changes in the way, but nobody sees any. */
  private async stoppedByKept(error: unknown): Promise<OperationResult | null> {
    if (!(error instanceof GitError) || error.kind !== 'would-overwrite') return null;
    const paths = (await this.repo.kept()).filter((path) => error.stderr.includes(path));
    if (paths.length === 0) return null;
    const { problem, suggestion } = describeKept(paths);
    return failed(`${problem} So Git stopped.`, suggestion, error.stderr);
  }

  private async environment(request: OperationRequest, operation: PlannedOperation): Promise<Record<string, string>> {
    if (FILE_ACTIONS.has(request.type)) return LITERAL_PATHS;
    const continues = request.type === 'continue' || request.type === 'skip';
    if (operation.script || (continues && (await hasActiveScript(this.repo)))) return scriptEnvironment(this.repo);
    return {};
  }

  private async write({ path, content }: NonNullable<PlannedOperation['writes']>): Promise<void> {
    const base = isAbsolute(path) ? this.repo.commonDir : this.repo.root;
    const check = await resolveContained(base, path, { noFollowLeaf: true });
    if (!check.inside) throw new Error('Refusing to write through a link outside the repository.');
    await mkdir(dirname(check.path), { recursive: true });
    await writeFile(check.path, content);
  }

  /** Git on Windows knows this mark, but the disk doesn’t. */
  private async mark({ path, runnable }: NonNullable<PlannedOperation['marks']>): Promise<void> {
    if (process.platform === 'win32') return;
    const check = await resolveContained(this.repo.root, path, { noFollowLeaf: true });
    const info = check.inside ? await lstat(check.path) : null;
    if (!info?.isFile()) throw new Error(`Refusing to change “${path}”, because it isn’t a file in the project.`);
    // Whoever can read it can run it, like Git does it.
    const allowed = (info.mode & 0o444) >> 2;
    await chmod(check.path, runnable ? info.mode | allowed : info.mode & ~0o111);
  }

  private capture(options: Parameters<typeof captureMoment>[2] = {}): Promise<Moment> {
    return captureMoment(this.repo, this.options.maxFileSize(), options);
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
      const wentBack =
        request.type === 'abort' ||
        (request.type === 'skip' &&
          after.inProgress === null &&
          after.headOid === started?.before.headOid &&
          after.headRef === started.before.headRef);
      if (isOurs && wentBack) {
        // Back to the start, so the action that began this has nothing left to undo.
        await this.points.save({ kind: 'snapshot', label, before, after, reverses: started.id, existing });
        return false;
      }
      if (isOurs && ['continue', 'skip', 'commit'].includes(request.type)) {
        // Undo should reverse the whole merge or rebase, not only its last step.
        await this.points.extend(started, before, after);
        return after.inProgress === null;
      }
    }

    // A file that’s too large for restore points is safe in the stash, but undo would delete that.
    const hidesFiles = request.type === 'stash' && before.skipped.some((path) => !after.skipped.includes(path));
    const reversible = before.inProgress === null && before.indexTree !== null && !hidesFiles;
    await this.points.save({ kind: reversible ? 'operation' : 'snapshot', label, before, after, existing });
    return reversible;
  }

  private async prepareReversal(type: 'undo' | 'redo'): Promise<Prepared> {
    const points = await this.points.list();
    const point = type === 'undo' ? nextUndo(points) : nextRedo(points);
    if (!point) return { ok: false, problem: `There’s nothing to ${type}.` };
    const check = await prepareReversal(this.repo, point, await this.capture({ stays: await this.trackedAgain(point) }));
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

  /** Files that are on disk, that Git tracks again after the reversal. Until then it may ignore them. */
  private async trackedAgain({ trees }: RestorePoint): Promise<string[]> {
    if (!trees.beforeIndex || !trees.afterIndex) return [];
    const [index, files] = await Promise.all([
      diffTrees(this.repo, trees.afterIndex, trees.beforeIndex),
      diffTrees(this.repo, trees.afterWorktree, trees.beforeWorktree),
    ]);
    const changes = new Set(files.map(({ path }) => path));
    return index.filter(({ path, oldMode, mode }) => oldMode === ABSENT && mode !== SUBMODULE && !changes.has(path)).map(({ path }) => path);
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
    const candidates = point.refs.filter(
      ({ ref, before, after }) => ref.startsWith('refs/heads/') && before !== null && after !== null,
    );
    const results = await Promise.all(
      candidates.map(async ({ before, after }) => (await this.repo.isPublished(after!)) && !(await this.repo.isAncestor(after!, before!))),
    );
    return results.includes(true);
  }

  private async undo(reversal: Reversal): Promise<OperationResult> {
    const { point, now } = reversal;
    await applyReversal(this.repo, reversal);
    await this.points.save({
      // Redo can’t bring back a merge or rebase that stopped halfway.
      ...(now.inProgress === null
        ? { kind: 'undo', label: point.label }
        : { kind: 'snapshot', label: `Undo ${point.label}` }),
      before: now,
      after: await this.capture({ before: now }),
      reverses: point.id,
    });
    return { status: 'done', message: `Undid: ${point.label}`, undoable: false };
  }

  private async redo(reversal: Reversal): Promise<OperationResult> {
    const { point } = reversal;
    await applyReversal(this.repo, reversal);
    // Without the undo, the action it reversed counts as done again.
    await this.points.remove([point.id]);
    return { status: 'done', message: `Redid: ${point.label}`, undoable: true };
  }
}

/** Leaves out commits that another one in the list builds on. */
function newestOfEachLine(commits: CommitSummary[]): CommitSummary[] {
  const parents = new Set(commits.flatMap((commit) => commit.parents));
  return commits.filter((commit) => !parents.has(commit.oid));
}

function failed(message: string, suggestion?: string, details?: string): OperationResult {
  return { status: 'failed', message, ...(suggestion ? { suggestion } : {}), ...(details ? { details } : {}) };
}

/** Git uploads the other tags even when some can’t be, so say which ones those are. */
function describeTags(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type !== 'pushAllTags' || !(error instanceof GitError) || error.kind !== 'tag-exists') return null;
  const names = rejectedTags(error.stderr);
  if (names.length === 0) return null;
  const listed = names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
  return failed(
    `Pushed your tags, except ${listed}. The remote uses ${names.length === 1 ? 'that name for another commit' : 'those names for other commits'}.`,
    'Tag your commits under other names, because others may already use the ones on the remote.',
    error.stderr,
  );
}

function describeNotes(request: OperationRequest, error: unknown): OperationResult | null {
  if (!(error instanceof GitError)) return null;
  if (request.type === 'getNotes' && /couldn’t find remote ref|couldn't find remote ref/i.test(error.stderr)) {
    return failed(`“${request.remote}” has no notes yet, so there’s nothing to get.`, undefined, error.stderr);
  }
  if (request.type === 'pushNotes' && (error.kind === 'non-fast-forward' || error.kind === 'diverged' || /\[rejected\]/.test(error.stderr))) {
    return failed(`“${request.remote}” has notes that you don’t have, so nothing was uploaded.`, 'Get the notes from there first, then send yours.', error.stderr);
  }
  return null;
}

function describeRenamedTag(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type !== 'renameTag' || !(error instanceof GitError) || !request.onRemote) return null;
  if (error.args.includes('push') && /stale info|\[rejected\]|already exists/.test(error.stderr)) {
    return failed(
      `The remote refused, so nothing changed. Either it doesn’t have “${request.tag}” the way it is here, or it already has “${request.to}”.`,
      'Fetch first, or rename the tag only on this computer.',
      error.stderr,
    );
  }
  if (error.args[0] !== 'update-ref') return null;
  return failed(`The remote has the name “${request.to}” now, but the tag changed here meanwhile, so it stays as it is here.`, 'Look at your tags, then fetch.', error.stderr);
}

/** Lines can look different without changing anything on their own, such as when only the last line break is new. */
function describeEmptyHalf(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type !== 'splitCommit' || !(error instanceof GitError)) return null;
  if (error.kind !== 'nothing-to-commit' && !/would make\s+it empty/.test(error.stderr)) return null;
  return failed('One of the two commits would be empty, so nothing changed.', 'Choose other lines.', error.stderr);
}

/** Git’s own words are about a rebase that’s already undone by now. */
function describeAdding(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type !== 'addToCommit' || !(error instanceof GitError)) return null;
  if (/would make\s+it empty/.test(error.stderr)) {
    return failed('That commit would be empty then, so nothing changed.', 'To remove a commit, edit your commits in the graph.', error.stderr);
  }
  if (error.kind !== 'conflicts') return null;
  return failed(
    'A newer commit changed the same lines, so these changes don’t fit into that one. Nothing changed.',
    'Choose a newer commit, or make a new one.',
    error.stderr,
  );
}

function describePatch(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type !== 'applyPatch' || !(error instanceof GitError)) return null;
  if (!['conflicts', 'unknown'].includes(error.kind)) return null;
  return request.as === 'commits'
    ? failed('The patch doesn’t fit your files, so nothing changed.', 'Try it as changes instead. Then you can settle the places that don’t fit.', error.stderr)
    : failed('The patch doesn’t fit your files, so nothing changed.', 'It may be for another version of the project. Try it on the branch it was made for.', error.stderr);
}

/** Git only says that the push or fetch isn’t a fast-forward, and what to do then depends on the branch. */
function describeUpdating(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type === 'updateFork' && error instanceof GitError && (error.kind === 'non-fast-forward' || error.kind === 'diverged')) {
    return failed(`“${request.branch}” has commits that the original project doesn’t, so it can’t just move forward.`, 'Move them to a new branch first, or merge the original project into this one.', error.stderr);
  }
  if (request.type !== 'updateBranch' || !(error instanceof GitError) || error.kind !== 'non-fast-forward') return null;
  return failed(`“${request.branch}” has commits that the remote doesn’t, so it can’t just move forward.`, 'Switch to it, then pull to combine them.', error.stderr);
}

/** Git’s own words are about names that nobody typed. */
function describePullRequest(request: OperationRequest, error: unknown): OperationResult | null {
  if (request.type !== 'getPullRequest' || !(error instanceof GitError)) return null;
  if (/couldn't find remote ref/i.test(error.stderr)) {
    return failed(
      'The remote has nothing with that number.',
      /^https?:/i.test(request.which.trim()) ? 'Check the link. The server may also not offer this to Git.' : 'Check the number, or paste the whole link, which also says what kind of server it is.',
      error.stderr,
    );
  }
  if (error.kind !== 'non-fast-forward' && error.kind !== 'diverged') return null;
  return failed(
    'Your branch for it has other commits than there are now. Its author may have changed them, or you added some.',
    'Rename or delete that branch, then get it again.',
    error.stderr,
  );
}

/** The search goes on from there, so say what to do about this version. */
function describeCheck(error: unknown): OperationResult | null {
  if (!(error instanceof CheckStopped)) return null;
  const { reason, code, output, details } = error;
  const [message, suggestion] =
    reason === 'not-found'
      ? ['The command couldn’t run, so nobody knows yet whether this version works.', 'Check how it’s written, and that the programs it needs are there. For some versions you may have to install them first, such as with npm ci && npm test.']
      : [`The command broke off with the code ${code}, so nobody knows whether this version works.`, 'Answer for this version yourself. Then the command can carry on.'];
  return { status: 'failed', message, suggestion, details, ...(output ? { output } : {}) };
}

function describeFailure(error: unknown): OperationResult {
  if (error instanceof GitError) return failed(error.message, error.suggestion, error.stderr || undefined);
  return failed(error instanceof Error ? error.message : 'Something went wrong.');
}
