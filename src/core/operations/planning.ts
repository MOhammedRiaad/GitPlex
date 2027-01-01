import { createHash } from 'node:crypto';
import { formatCommand } from '../../shared/quote';
import type { FileChange, OperationPlan, PlanStep, Ref, RepoState, Risk } from '../../shared/types';
import type { HookChange } from '../git/hooks';
import { type CommitList, findStart, type PlanContext } from './context';
import type { RebaseScript } from './rebaseScript';
import type { Rebuild } from '../git/pastFile';
import type { SpreadRebuild } from '../git/spread';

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
  /** Commits to build again without a file. The steps show the commands for it, and don’t run by themselves. */
  rebuild?: Rebuild;
  /** Commits to build again with changes in them, and the branches that come along. The steps don’t run by themselves here either. */
  spread?: { rebuild: SpreadRebuild; refs: { fullName: string; oid: string }[] };
  /** What a step that ends with “-” reads from standard input. */
  input?: Buffer;
  /** Exit codes that count as success. Defaults to only 0. */
  okCodes?: readonly number[];
  /** A change to a hook, which is a file and has no Git command. */
  hook?: HookChange;
  /** Remembered conflict solutions to remove, by their IDs, or all of them. There’s no Git command for these. */
  forgets?: string[];
  forgetsAll?: boolean;
  /** Untracked files that the steps delete. Git before 2.27 skips some of them without saying so. */
  deletes?: string[];
  /** Commands that leave the operation the steps started, in case one of them fails. */
  rollback?: string[][];
  /** The commit to go back to then, with what’s staged as it was. */
  returnTo?: string;
  /** A file to write before the steps run. The path starts at the top of the project, or is a full one. */
  writes?: { path: string; content: Buffer };
  /** A command to try on each version. The step shows what Git gets, without what’s around it. */
  check?: string;
  /** The file to mark on disk too, where the system has such marks. */
  marks?: { path: string; runnable: boolean };
  /** Files that Git stops tracking. Without this, restore points would take them for deleted. */
  staysOnDisk?: string[];
  /** Untracked files to omit from both before and after restore snapshots (e.g., files being ignored). */
  skipCapture?: string[];
  /** Ignored files that the restore point needs too. */
  alsoCapture?: string[];
  /**
   * new: the first step puts uncommitted changes aside. waiting: an earlier action did.
   * Either way, the last step brings them back, once nothing is in progress anymore.
   */
  aside?: 'new' | 'waiting';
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
  rebuild?: Rebuild;
  spread?: PlannedOperation['spread'];
  input?: Buffer;
  okCodes?: readonly number[];
  hook?: HookChange;
  forgets?: string[];
  forgetsAll?: boolean;
  deletes?: string[];
  rollback?: string[][];
  returnTo?: string;
  writes?: { path: string; content: Buffer };
  check?: string;
  marks?: { path: string; runnable: boolean };
  staysOnDisk?: string[];
  skipCapture?: string[];
  /** Identifies content that the plan depends on and doesn’t show. */
  seal?: string;
  state: RepoState;
}

export function accept(draft: Draft): Planned {
  const { label, doneMessage, restorePoint = true, script, rebuild, spread, input, okCodes, hook, forgets, forgetsAll, deletes, rollback, returnTo, writes, check, marks, staysOnDisk, skipCapture, seal, state, warnings = [], ...rest } = draft;
  const plan = { ...rest, warnings };
  return {
    ok: true,
    operation: {
      plan: { ...plan, fingerprint: fingerprint(plan, state.head, script, seal) },
      label: label ?? draft.title,
      doneMessage,
      restorePoint,
      ...(script ? { script } : {}),
      ...(rebuild ? { rebuild } : {}),
      ...(spread ? { spread } : {}),
      ...(input ? { input } : {}),
      ...(okCodes ? { okCodes } : {}),
      ...(hook ? { hook } : {}),
      ...(forgets ? { forgets } : {}),
      ...(forgetsAll ? { forgetsAll } : {}),
      ...(deletes ? { deletes } : {}),
      ...(rollback ? { rollback } : {}),
      ...(returnTo ? { returnTo } : {}),
      ...(writes ? { writes } : {}),
      ...(check ? { check } : {}),
      ...(marks ? { marks } : {}),
      ...(staysOnDisk ? { staysOnDisk } : {}),
      ...(skipCapture && skipCapture.length > 0 ? { skipCapture } : {}),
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

export function fitsOneCommand(paths: Iterable<string>): boolean {
  return [...paths].reduce((size, path) => size + path.length + 3, 0) <= MAX_PATH_CHARACTERS;
}

/** Every path these changes touch. A renamed file has two. */
export function touchedPaths(files: readonly FileChange[]): string[] {
  return [
    ...new Set(files.flatMap(({ path, origPath, kind }) => (origPath && kind === 'renamed' ? [origPath, path] : [path]))),
  ];
}

/** A file on one side and a folder of the same name on the other. Git can only handle these together. */
export function replacement(left: Iterable<string>, right: Iterable<string>): [string, string] | null {
  const [ours, theirs] = [new Set(left), new Set(right)];
  const inside = (paths: ReadonlySet<string>, folders: ReadonlySet<string>): [string, string] | null => {
    for (const path of paths) {
      for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
        if (folders.has(path.slice(0, end))) return [path.slice(0, end), path];
      }
    }
    return null;
  };
  return inside(ours, theirs) ?? inside(theirs, ours);
}

export function hasTrackedChanges(state: RepoState): boolean {
  return [...state.staged, ...state.unstaged, ...state.conflicted].some((file) => file.kind !== 'untracked');
}

/** A warning about other branches and tags, which stay on commits that get rewritten. */
export function leftBehind(state: RepoState, rewritten: { has(oid: string): boolean }, except: ReadonlySet<string> = new Set()): string[] {
  const names = state.refs
    .filter((ref) => !except.has(ref.fullName) && ref.kind !== 'remote' && !(ref.kind === 'local' && ref.name === state.head.branch) && rewritten.has(ref.oid))
    .map((ref) => `“${ref.name}”`);
  if (names.length === 0) return [];
  if (names.length === 1) return [`${names[0]} keeps the old commits.`];
  const listed = names.length > 5 ? [...names.slice(0, 4), `${names.length - 4} others`] : names;
  return [`${listed.slice(0, -1).join(', ')} and ${listed.at(-1)} keep the old commits.`];
}

export function localNames(state: RepoState): string[] {
  return state.refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name);
}

/**
 * Short names that Git looks up somewhere else first: files such as `.git/ORIG_HEAD`, folders such as
 * `refs/heads`, and complete object IDs.
 */
const TAKEN =
  /^(?:@|[a-z_]*HEAD|AUTO_MERGE|MERGE_AUTOSTASH|NOTES_MERGE_REF|NOTES_MERGE_PARTIAL|BISECT_EXPECTED_REV|stash|[0-9a-f]{40}|[0-9a-f]{64})$|^(?:refs|heads|tags|remotes|notes|stash|bisect|replace|rewritten|original|prefetch|worktree|worktrees|main-worktree)\//i;

/**
 * The short name, or the full one when Git could take the short one for something else. That’s more than a
 * wrong start: `git switch --create` only notices after it has changed the files.
 */
export function refArgument(state: RepoState, ref: Ref): string {
  // Windows and macOS find `refs/tags/release` for a branch named Release.
  const name = ref.name.toLowerCase();
  const ambiguous =
    // A dash starts an option. A push takes a plus sign off, and overwrites the branch with the rest of the name.
    /^[-+]/.test(name) ||
    TAKEN.test(name) ||
    state.refs.some((other) => other.name.toLowerCase() === name && other.fullName !== ref.fullName) ||
    // The name of a remote stands for its main branch.
    state.remotes.some((remote) => remote.toLowerCase() === name);
  return ambiguous ? ref.fullName : ref.name;
}

export function startArgument(state: RepoState, startPoint: string): string {
  const ref = findStart(state, startPoint);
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

export const CARRIES = ' Your uncommitted changes come along if they don’t clash.';

export function carriesChanges(state: RepoState): string {
  return state.staged.length + state.unstaged.length > 0 ? CARRIES : '';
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
  return state.sparse && (major > 2 || (major === 2 && minor >= 34)) ? ['--sparse'] : [];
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
