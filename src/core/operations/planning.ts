import { createHash } from 'node:crypto';
import { formatCommand } from '../../shared/quote';
import type { OperationPlan, PlanStep, Ref, RepoState, Risk } from '../../shared/types';
import type { HookChange } from '../git/hooks';
import { type CommitList, findMergeable, type PlanContext } from './context';
import type { RebaseScript } from './rebaseScript';

/** Building blocks for plans. */

/** A plan plus what the service needs to run it. */
export interface PlannedOperation {
  plan: OperationPlan;
  /** Names the action in the undo history, such as “Merge login”. */
  label: string;
  /** Shown when it worked. */
  doneMessage: string;
  /** Whether to take a restore point around it. */
  restorePoint: boolean;
  /** Instructions for an interactive rebase. */
  script?: RebaseScript;
  /** What the steps read from standard input. */
  input?: Buffer;
  /** Exit codes that count as success. Defaults to only 0. */
  okCodes?: readonly number[];
  /** A change to a hook, which is a file and has no Git command. */
  hook?: HookChange;
}

export type Planned = { ok: true; operation: PlannedOperation } | { ok: false; problem: string; suggestion?: string };

/** Windows limits a command line to about 32,000 characters. */
const MAX_PATH_CHARACTERS = 20_000;

export const UNDO_YES = { available: true, note: 'You can undo this with one click.' };
export const UNDO_NOT_NEEDED = { available: false, note: 'This doesn’t change your files or branches.' };

export const PUBLISHED_WARNING =
  'This commit is already on a remote. Rewriting it means a force push, which affects anyone who has it. Reverting is safer.';

interface Draft extends Omit<OperationPlan, 'fingerprint' | 'warnings'> {
  warnings?: string[];
  label?: string;
  doneMessage: string;
  restorePoint?: boolean;
  script?: RebaseScript;
  input?: Buffer;
  okCodes?: readonly number[];
  hook?: HookChange;
  state: RepoState;
}

export function accept(draft: Draft): Planned {
  const { label, doneMessage, restorePoint = true, script, input, okCodes, hook, state, warnings = [], ...rest } = draft;
  const plan = { ...rest, warnings };
  return {
    ok: true,
    operation: {
      plan: { ...plan, fingerprint: fingerprint(plan, state.head, script) },
      label: label ?? draft.title,
      doneMessage,
      restorePoint,
      ...(script ? { script } : {}),
      ...(input ? { input } : {}),
      ...(okCodes ? { okCodes } : {}),
      ...(hook ? { hook } : {}),
    },
  };
}

export function refuse(problem: string, suggestion?: string): Planned {
  return { ok: false, problem, ...(suggestion ? { suggestion } : {}) };
}

export function fingerprint(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

export function step(args: string[], explanation: string): PlanStep {
  return { args, command: formatCommand(args), explanation };
}

export function withPaths(command: string[], paths: string[], explanation: string): PlanStep[] {
  const steps: PlanStep[] = [];
  let batch: string[] = [];
  let size = 0;
  for (const path of paths) {
    if (batch.length > 0 && size + path.length > MAX_PATH_CHARACTERS) {
      steps.push(step([...command, ...batch], explanation));
      batch = [];
      size = 0;
    }
    batch.push(path);
    size += path.length + 3;
  }
  if (batch.length > 0) steps.push(step([...command, ...batch], explanation));
  return steps;
}

export function localNames(state: RepoState): string[] {
  return state.refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name);
}

/** The short name, or the full one when another ref has the same short name. */
export function refArgument(state: RepoState, ref: Ref): string {
  const ambiguous = state.refs.some((other) => other.name === ref.name && other.fullName !== ref.fullName);
  return ambiguous ? ref.fullName : ref.name;
}

export function startArgument(state: RepoState, startPoint: string): string {
  const ref = findMergeable(state, startPoint);
  return ref ? refArgument(state, ref) : startPoint;
}

export function splitRemoteBranch(state: RepoState, name: string): { remote: string; branch: string } | null {
  const remote = state.remotes
    .filter((candidate) => name.startsWith(`${candidate}/`))
    .sort((a, b) => b.length - a.length)[0];
  return remote ? { remote, branch: name.slice(remote.length + 1) } : null;
}

export const NO_REMOTE = {
  problem: 'This repository isn’t connected to a remote.',
  suggestion: 'Connect it under Project setup first.',
};

/** Where things go when nobody said so. */
export function defaultRemote(state: RepoState): string | null {
  return state.remotes.includes('origin') ? 'origin' : (state.remotes[0] ?? null);
}

export function carriesChanges(state: RepoState): string {
  return state.staged.length + state.unstaged.length > 0
    ? ' Your uncommitted changes come along if they don’t clash.'
    : '';
}

export function orphanNotice(
  orphans: CommitList,
  risk: Risk,
): Pick<OperationPlan, 'risk' | 'warnings'> & Partial<Pick<OperationPlan, 'commits'>> {
  if (orphans.total === 0) return { risk, warnings: [] };
  return {
    risk: 'caution',
    warnings: [`You’ll leave behind ${countCommits(orphans.total)} that no branch holds. Create a branch to keep them.`],
    commits: { heading: 'Commits not on any branch', ...orphans },
  };
}

export function conflictNotice(
  predicted: string[] | null,
): Pick<OperationPlan, 'risk' | 'warnings'> & Partial<Pick<OperationPlan, 'files'>> {
  if (!predicted || predicted.length === 0) return { risk: 'safe', warnings: [] };
  return {
    risk: 'caution',
    warnings: [`Expect conflicts in ${countFiles(predicted)}. You’ll choose what to keep, or you can abort.`],
    files: { heading: 'Likely conflicts', paths: predicted },
  };
}

/** Without this, Git doesn’t add or remove files outside the folders of a sparse checkout. */
export function outsideFlag({ state, gitVersion: [major, minor] }: PlanContext): string[] {
  return state.sparse && (major > 2 || minor >= 34) ? ['--sparse'] : [];
}

export function countFiles(files: readonly unknown[]): string {
  return files.length === 1 ? '1 file' : `${files.length} files`;
}

export function countCommits(total: number): string {
  return total === 1 ? '1 commit' : `${total} commits`;
}

export function shorten(text: string, length = 50): string {
  return text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`;
}
