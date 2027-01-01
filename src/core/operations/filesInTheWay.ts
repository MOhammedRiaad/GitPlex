import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { OperationRequest, RepoState } from '../../shared/types';
import type { Repository } from '../git/repository';
import { ignoredOnDisk } from '../git/ignoredOnDisk';
import { describeKept, keptAmong } from '../git/kept';
import { mapLimit } from '../git/safePath';
import type { PlanContext } from './context';
import { namedPaths } from './planKept';
import { fingerprint, type Planned, refuse } from './planning';
import { firstInstruction, keepSameMessages } from './rebaseRange';

/**
 * Git never replaces new files without asking, but it does replace files it was told to ignore, such as
 * settings with passwords. It takes them for something that can be built again.
 */
export interface FilesInTheWay {
  /** Ignored files that another version takes the place of. */
  replaced: string[];
  /** The ones of those that are too large for a restore point. */
  tooLarge: string[];
  /** Ignored files that older commits have. Building those again would replace the files and then delete them. */
  passed: string[];
  /** Files somebody keeps to themselves, that this would change. */
  kept: string[];
}

export const NOTHING_IN_THE_WAY: FilesInTheWay = { replaced: [], tooLarge: [], passed: [], kept: [] };

const names = (output: string) => output.split('\0').filter(Boolean);

export async function findFilesInTheWay(
  repo: Repository,
  request: OperationRequest,
  context: PlanContext,
  maxFileSize: number,
): Promise<FilesInTheWay> {
  const { state } = context;
  const head = state.head.oid;
  if (!head) return NOTHING_IN_THE_WAY;
  const [arriving, passing, changing] = await Promise.all([
    arrivingPaths(repo, head, request, context, false),
    passedPaths(repo, head, request, context),
    state.kept.length > 0 ? arrivingPaths(repo, head, request, context, true) : [],
  ]);
  const [replaced, passed] = await Promise.all([ignoredOnDisk(repo, arriving), ignoredOnDisk(repo, passing)]);
  const sizes = await mapLimit(replaced, 32, (path) => lstat(join(repo.root, path)).then(({ size }) => size, () => 0));
  return { replaced, tooLarge: replaced.filter((_, index) => sizes[index]! > maxFileSize), passed, kept: keptAmong(state.kept, [...changing, ...passing, ...namedPaths(request, state)]) };
}

/** Files that will be on disk afterwards and may not be there now. With `every`, also those that only change. */
export async function arrivingPaths(repo: Repository, head: string, request: OperationRequest, context: PlanContext, every: boolean): Promise<string[]> {
  const { state, target } = context;
  const branch = (name: string) => state.refs.find((ref) => ref.kind !== 'tag' && ref.name === name)?.oid ?? null;
  const newIn = async (commit: string | null | undefined) =>
    commit ? names((await repo.read(['diff-tree', '-r', '-z', '--name-only', '--no-renames', ...(every ? [] : ['--diff-filter=A']), head, commit])).stdout) : [];
  switch (request.type) {
    case 'switchBranch':
      return newIn(branch(request.branch));
    case 'trackBranch':
      return newIn(branch(request.remoteBranch));
    case 'createBranch':
      return request.checkout && request.startPoint ? newIn(target?.oid) : [];
    case 'checkoutCommit':
    case 'goBack':
    case 'merge':
    case 'pull':
    case 'updateFork':
      return newIn(target?.oid);
    case 'moveBranch':
      return ['uncommitted', 'nothing', ...(every ? ['unstaged'] : [])].includes(request.keep) ? newIn(target?.oid) : [];
    case 'cherryPick':
    case 'revert': {
      if (!target) return [];
      const range = target.parents[0] ? [target.parents[0], target.oid] : ['--root', '--no-commit-id', target.oid];
      return names((await repo.read(['diff-tree', '-r', '-z', '--name-only', '--no-renames', ...range])).stdout);
    }
    case 'copyCommits': {
      if (request.commits.length === 0 || !context.copying) return [];
      const stdin = context.copying.found.map(({ oid }) => `${oid}\n`).join('');
      const args = ['diff-tree', '--stdin', '-r', '-z', '--root', '--no-commit-id', '--name-only', '--no-renames'];
      return [...new Set(names((await repo.read(args, { stdin })).stdout))];
    }
    case 'revertCommits': {
      const [plain, merges] = [false, true].map((merge) => context.reverting.filter(({ parents }) => parents.length > 1 === merge));
      const args = ['diff-tree', '--stdin', '-r', '-z', '--root', '--no-commit-id', '--name-only', '--no-renames'];
      const changed = plain!.length > 0 ? names((await repo.read(args, { stdin: plain!.map(({ oid }) => `${oid}\n`).join('') })).stdout) : [];
      const merged = await mapLimit(merges!, 4, async ({ oid, parents }) =>
        names((await repo.read(['diff-tree', '-r', '-z', '--name-only', '--no-renames', parents[0]!, oid])).stdout),
      );
      return [...new Set([...changed, ...merged.flat()])];
    }
    case 'applyPatch':
      // For changes that don’t become commits, Git refuses by itself.
      return request.as === 'commits' || every ? (context.patch?.paths ?? []) : [];
    case 'pickFiles':
      // The plan already looked for files on disk that Git doesn’t track.
      return every ? (context.part?.paths ?? []) : [];
    case 'applyStash':
      return context.stashFiles;
    case 'branchFromStash':
      return [...(await newIn(target?.oid)), ...context.stashFiles];
    case 'takeStashed':
      return request.paths;
    case 'takeVersion':
      return context.version?.present ?? [];
    case 'restoreFiles':
      return request.paths;
    default:
      return [];
  }
}

/** Files that only exist on the way, while Git builds commits again or looks through them. */
async function passedPaths(repo: Repository, head: string, request: OperationRequest, context: PlanContext): Promise<string[]> {
  const { target, range } = context;
  const changedSince = async (...revisions: string[]) =>
    names((await repo.read(['log', '-z', '--format=', '--name-only', '--no-renames', '-m', ...revisions, '--'])).stdout.replaceAll('\n', ''));
  const from = (parent: string | undefined) => (parent ? [head, `^${parent}`] : [head]);
  switch (request.type) {
    case 'rebase': {
      // Git goes back no further than it has to.
      const first = firstInstruction(keepSameMessages(request.items, context.sameMessages), range);
      if (range.length === 0 || first === -1) return [];
      return changedSince(...from(first > 0 ? range[first - 1]!.oid : (request.base ?? undefined)));
    }
    case 'changeAuthor':
      return target?.inHead && target.oid !== head ? changedSince(...from(target.parents[0])) : [];
    case 'splitCommit':
      return target?.inHead ? changedSince(...from(target.parents[0])) : [];
    case 'addToCommit': {
      if (!target?.inHead || target.oid === head) return [];
      const deleted = context.state.staged.filter((file) => file.kind === 'deleted').map((file) => file.path);
      return [...(await changedSince(...from(target.parents[0]))), ...deleted];
    }
    case 'bisectStart':
      return target?.inHead ? changedSince(head, `^${target.oid}`) : [];
    case 'merge':
    case 'pull':
      return request.strategy === 'rebase' && target ? changedSince(head, `^${target.oid}`) : [];
    default:
      return [];
  }
}

const list = (paths: readonly string[]) => paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${paths.length - 5} more` : '');

/** Says in the plan what happens to ignored files, or refuses when they would just disappear. */
export function mindFilesInTheWay(planned: Planned, { inTheWay }: PlanContext, state: RepoState): Planned {
  const { replaced, tooLarge, passed, kept: own } = inTheWay;
  if (planned.ok && own.length > 0) {
    const { problem, suggestion } = describeKept(own);
    return refuse(problem, suggestion);
  }
  if (!planned.ok || replaced.length + passed.length === 0) return planned;
  if (passed.length > 0) {
    return refuse(
      `Git ignores ${list(passed)}, but older commits have ${passed.length === 1 ? 'that file' : 'those files'}, so this would delete your copy.`,
      'Move your copy to another folder first, and put it back afterwards.',
    );
  }
  const { operation } = planned;
  const { plan } = operation;
  const one = replaced.length === 1;
  const kept = state.inProgress === null && tooLarge.length === 0;
  const warnings = [
    ...plan.warnings,
    `This replaces ${list(replaced)}, which Git ignores here. ${kept ? 'Undo and Recover have your copy.' : `Save ${one ? 'a copy' : 'copies'} first if you need ${one ? 'it' : 'them'}.`}`,
  ];
  const risk = plan.risk === 'danger' || !kept ? 'danger' : 'caution';
  return {
    ok: true,
    operation: {
      ...operation,
      restorePoint: true,
      alsoCapture: replaced,
      plan: { ...plan, warnings, risk, fingerprint: fingerprint(plan.fingerprint, replaced, tooLarge) },
    },
  };
}
