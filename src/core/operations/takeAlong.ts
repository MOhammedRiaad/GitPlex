import type { OperationRequest, PlanStep, RepoState, Risk } from '../../shared/types';
import { keptAmong } from '../git/kept';
import type { Repository } from '../git/repository';
import { arrivingPaths } from './filesInTheWay';
import type { PlanContext } from './context';
import { CARRIES, countFiles, fingerprint, type Planned, shorten, step, touchedPaths } from './planning';

/**
 * Git refuses to switch, pull or merge when that would overwrite uncommitted changes. Stashing them,
 * running the action and getting them back is what people do by hand then. A plan can do it as one action.
 */
export interface AlongFacts {
  /** Changed files that the action would overwrite, or that stop Git from starting it. */
  files: string[];
  /** Files where the changes won’t fit afterwards, or null when unknown. */
  conflicts: string[] | null;
}

/** Actions that move to other commits, and that take uncommitted changes along where they can. Editing commits does too. */
const MOVING = ['switchBranch', 'trackBranch', 'createBranch', 'checkoutCommit', 'getPullRequest', 'pull', 'merge', 'updateFork'] as const satisfies readonly OperationRequest['type'][];

export function canTakeAlong(request: OperationRequest): boolean {
  // Stopping at a commit is for changing files, which would get mixed up with the ones put aside.
  if (request.type === 'rebase') return request.items.every((item) => item.action !== 'edit');
  // A squash ends with staged changes, which would get mixed up with the user’s own.
  return (MOVING as readonly string[]).includes(request.type) && !(request.type === 'merge' && request.strategy === 'squash');
}

export async function readAlong(repo: Repository, request: OperationRequest, context: PlanContext): Promise<AlongFacts | null> {
  const { state, target } = context;
  const head = state.head.oid;
  if (!head || !canTakeAlong(request) || state.inProgress !== null || state.conflicted.length > 0) return null;
  const tracked = [...state.staged, ...state.unstaged].filter((file) => file.kind !== 'untracked');
  // Git leaves these out of a stash, so they’d stay behind.
  if (tracked.length === 0 || tracked.some((file) => file.submodule)) return null;
  const changed = touchedPaths(tracked);

  // What a pull request has isn’t known until it’s here, and Git doesn’t start a rebase with any changes.
  const rebases = request.type === 'rebase' || ((request.type === 'pull' || request.type === 'merge') && request.strategy === 'rebase');
  const always = request.type === 'getPullRequest' || rebases;
  if (always) return { files: changed, conflicts: null };

  const merges = (request.type === 'pull' || request.type === 'merge') && target !== null && !target.containsHead;
  if (merges) {
    if (target.inHead) return null;
    const base = await repo.mergeBase(head, target.oid);
    const theirs = base ? await namesBetween(repo, base, target.oid) : [];
    // With anything staged, Git doesn’t even start.
    const files = new Set([...touchedPaths(state.staged), ...keptAmong(changed, theirs)]);
    return files.size > 0 ? { files: changed.filter((path) => files.has(path)), conflicts: null } : null;
  }
  const files = keptAmong(changed, await arrivingPaths(repo, head, request, context, true));
  if (files.length === 0) return null;
  return { files, conflicts: await predict(repo, state, request, context, head) };
}

async function namesBetween(repo: Repository, from: string, to: string): Promise<string[]> {
  return (await repo.read(['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to])).stdout.split('\0').filter(Boolean);
}

/** Tries it out without touching any file. */
async function predict(repo: Repository, state: RepoState, request: OperationRequest, { target }: PlanContext, head: string): Promise<string[] | null> {
  const name = request.type === 'switchBranch' ? request.branch : request.type === 'trackBranch' ? request.remoteBranch : null;
  const kind = request.type === 'switchBranch' ? 'local' : 'remote';
  const destination = name === null ? target?.oid : state.refs.find((ref) => ref.kind === kind && ref.name === name)?.oid;
  if (!destination || !repo.supports(2, 40)) return null;
  // Makes a commit like a stash, and doesn’t put it in the list. Only a hint, so never fail because of it.
  const stash = await repo.read(['stash', 'create']).then(({ stdout }) => stdout.trim(), () => '');
  return stash ? ((await repo.predictPick(destination, stash, head))?.conflicts ?? null) : null;
}

const list = (paths: readonly string[]) => paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${paths.length - 5} more` : '');

const BACK = step(['stash', 'pop', '--index'], 'Brings your changes back, staged or not as they were.');

function around(planned: Extract<Planned, { ok: true }>, aside: 'new' | 'waiting', before: PlanStep[], change: { summary: string; risk?: Risk; warnings?: string[] }): Planned {
  const { operation } = planned;
  const { plan } = operation;
  const steps = [...before, ...plan.steps, BACK];
  return {
    ok: true,
    operation: { ...operation, aside, plan: { ...plan, steps, ...change, fingerprint: fingerprint(plan.fingerprint, steps, change) } },
  };
}

/** Adds the steps that put changes aside, and the one that brings them back. */
export function takeAlong(request: OperationRequest, planned: Planned, { state, along }: PlanContext): Planned {
  if (!planned.ok) return planned;
  const { plan, label } = planned.operation;
  if (along) {
    const { files, conflicts } = along;
    const starts = request.type === 'rebase' || ((request.type === 'pull' || request.type === 'merge') && request.strategy === 'rebase');
    return around(planned, 'new', [step(['stash', 'push', '--message', `Put aside for: ${shorten(label, 60)}`], 'Puts your changes aside for a moment.')], {
      summary: plan.summary.replace(CARRIES, ''),
      risk: plan.risk === 'danger' ? 'danger' : 'caution',
      warnings: [
        ...plan.warnings,
        starts
          ? 'You have uncommitted changes. GitPlex puts them aside first, and brings them back at the end.'
          : `You have uncommitted changes in ${list(files)} that this could overwrite. GitPlex puts your changes aside first, and brings them back at the end.`,
        ...(conflicts && conflicts.length > 0
          ? [`Your changes overlap with the new version in ${countFiles(conflicts)}: ${list(conflicts)}. You’ll choose what to keep.`]
          : []),
      ],
    });
  }
  const finishes = ['continue', 'skip', 'abort'].includes(request.type) || (request.type === 'commit' && state.inProgress === 'merge');
  if (state.aside && finishes && !state.editing) {
    return around(planned, 'waiting', [], { summary: `${plan.summary} Then it brings back the changes you had before.`.trim() });
  }
  return planned;
}
