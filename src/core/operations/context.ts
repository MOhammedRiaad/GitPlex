import type { CommitSummary, FileChange, OperationRequest, Ref, RepoState } from '../../shared/types';
import type { Repository } from '../git/repository';
import { firstRewritten } from './rebaseRange';
import { splitBySize, untrackedPaths } from '../undo/moment';

export interface CommitList {
  items: CommitSummary[];
  total: number;
}

/** More than anyone edits by hand, and the limit for requests from the interface. */
export const MAX_REBASE = 200;

export const NO_COMMITS: CommitList = { items: [], total: 0 };

/** Facts about the repository that a plan depends on. Gathered up front so planning stays pure. */
export interface PlanContext {
  state: RepoState;
  gitVersion: readonly [number, number, number];
  /** The commit at HEAD, with whether a remote branch contains it. */
  headCommit: (CommitSummary & { published: boolean }) | null;
  /** The commit named by the request, such as a start point, a branch to merge or a commit to revert. */
  target: (CommitSummary & { inHead: boolean; containsHead: boolean }) | null;
  /** Commits the target has that HEAD doesn’t. */
  incoming: CommitList;
  /** Commits HEAD has that the target, or the upstream when pushing, doesn’t. */
  outgoing: CommitList;
  /** Files expected to conflict, or null when unknown. */
  predictedConflicts: string[] | null;
  /** Commits that no other branch or tag would hold on to. */
  orphans: CommitList;
  /** Untracked files a restore point can’t include. */
  unrecoverable: string[];
  /** What happens when a copied commit or a stash is applied, or null when unknown. */
  pick: { conflicts: string[]; changesNothing: boolean } | null;
  stashFiles: string[];
  /** Commits a rebase would rewrite, oldest first. */
  range: CommitSummary[];
  /** Whether a remote branch has any of the commits that get rewritten. */
  rewritesPublished: boolean;
  /** The recorded action to bring files back from. */
  recovery: { label: string; tree: string; files: FileChange[] } | null;
  /** Conflicted files that still have conflict markers in them. */
  markers: string[];
}

export function emptyContext(state: RepoState): PlanContext {
  return {
    state,
    gitVersion: [2, 40, 0],
    headCommit: null,
    target: null,
    incoming: NO_COMMITS,
    outgoing: NO_COMMITS,
    predictedConflicts: null,
    orphans: NO_COMMITS,
    unrecoverable: [],
    pick: null,
    stashFiles: [],
    range: [],
    rewritesPublished: false,
    recovery: null,
    markers: [],
  };
}

export async function buildContext(
  repo: Repository,
  state: RepoState,
  request: OperationRequest,
  maxFileSize: number,
): Promise<PlanContext> {
  const context = { ...emptyContext(state), gitVersion: repo.gitVersion };
  const head = state.head.oid;
  if (head && ['commit', 'uncommit'].includes(request.type)) {
    context.headCommit = await repo.commit(head);
  }

  const revision = targetRevision(state, request);
  const summary = revision === null ? null : await repo.find(revision);
  if (summary) {
    const target = summary.oid;
    // Unrelated histories are ahead and behind too, so this never mistakes them for merged.
    const { ahead, behind } = head ? await repo.distance(head, target) : { ahead: 0, behind: 1 };
    const inHead = behind === 0;
    const containsHead = head !== null && ahead === 0;
    context.target = { ...summary, inHead, containsHead };

    if (head && ['merge', 'pull', 'push'].includes(request.type)) {
      const diverged = !inHead && !containsHead;
      [context.incoming, context.outgoing, context.predictedConflicts] = await Promise.all([
        repo.commits([target, `^${head}`]),
        repo.commits([head, `^${target}`]),
        diverged && request.type !== 'push' ? repo.predictConflicts(head, target) : diverged ? null : [],
      ]);
    }
  }

  switch (request.type) {
    case 'push':
      if (head && !summary) context.outgoing = await repo.commits([head, '--not', '--remotes']);
      break;
    case 'deleteBranch': {
      const ref = findRef(state, 'local', request.branch);
      if (ref) context.orphans = await repo.commits(orphanQuery(ref.fullName, state.head.oid));
      break;
    }
    case 'switchBranch':
    case 'trackBranch':
    case 'checkoutCommit':
      if (head && state.head.branch === null) {
        context.orphans = await repo.commits([head, '--not', '--branches', '--tags', '--remotes']);
      }
      break;
    case 'cherryPick':
      if (head && summary && !context.target!.inHead) {
        // The first commit of a repository has no parent to compare with.
        context.pick = summary.parents[0] ? await repo.predictPick(head, summary.oid, summary.parents[0]) : null;
      }
      break;
    case 'applyStash':
    case 'dropStash': {
      const { stash } = request;
      if (!head || !state.stashes.some(({ oid }) => oid === stash)) break;
      [context.stashFiles, context.pick] = await Promise.all([
        repo.stashFiles(stash),
        request.type === 'applyStash' ? repo.predictPick(head, stash, `${stash}^1`) : null,
      ]);
      break;
    }
    case 'rebase': {
      if (!head) break;
      const { items } = await repo.commits([head, ...(request.base ? [`^${request.base}`] : [])], MAX_REBASE + 1);
      context.range = items.reverse();
      const first = firstRewritten(request.items, context.range);
      const oldest = context.range[first];
      context.rewritesPublished = oldest !== undefined && (await repo.isPublished(oldest.oid));
      break;
    }
    case 'stash':
    case 'discard':
      context.unrecoverable = (await splitBySize(repo, untrackedPaths(state.unstaged), maxFileSize)).skipped;
      break;
    case 'resolve':
    case 'stage': {
      const requested = new Set(request.paths);
      context.markers = await repo.withConflictMarkers(
        state.conflicted.map((file) => file.path).filter((path) => requested.has(path)),
      );
      break;
    }
  }
  return context;
}

function orphanQuery(fullName: string, head: string | null): string[] {
  return [fullName, '--not', `--exclude=${fullName}`, '--branches', '--tags', '--remotes', ...(head ? [head] : [])];
}

function targetRevision(state: RepoState, request: OperationRequest): string | null {
  switch (request.type) {
    case 'merge':
      return findMergeable(state, request.source)?.fullName ?? null;
    case 'pull':
    case 'push':
      return state.head.upstream && !state.head.upstreamGone ? upstreamRef(state)?.fullName ?? null : null;
    case 'createBranch':
      return request.startPoint ?? state.head.oid;
    case 'revert':
    case 'cherryPick':
    case 'checkoutCommit':
      return request.commit;
    default:
      return null;
  }
}

export function findRef(state: RepoState, kind: Ref['kind'], name: string): Ref | null {
  return state.refs.find((ref) => ref.kind === kind && ref.name === name) ?? null;
}

export function findMergeable(state: RepoState, name: string): Ref | null {
  return findRef(state, 'local', name) ?? findRef(state, 'remote', name);
}

export function upstreamRef(state: RepoState): Ref | null {
  return state.head.upstream ? findRef(state, 'remote', state.head.upstream) : null;
}
