import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChosenLines, CommitDetails, CommitSummary, FileChange, Hooks, Identity, LargeFiles, OperationRequest, RebaseItem, Ref, Remote, RepoState } from '../../shared/types';
import { type PatchResult, readCommitPatch, readPatch } from '../git/filePatch';
import { isObjectId, type Repository } from '../git/repository';
import { mapLimit } from '../git/safePath';
import { exists, listWorktrees } from '../git/worktrees';
import { type ConflictResult, readConflict } from '../git/conflictFile';
import { diffTrees, SUBMODULE } from '../git/trees';
import type { TreeChange } from '../git/parsers';
import type { SubmoduleFacts } from '../git/submodules';
import { changedFile, isLinesRequest, linesSide } from './planLines';
import { type CombineFacts, readCombining } from './planCombine';
import { type CloneFacts, readClone } from './planFullHistory';
import { commitsToRevert } from './planRevertCommits';
import { cleanPath, pathProblem } from './planPastFile';
import type { NoteFacts } from './planNotes';
import type { TagFacts } from './planTags';
import type { Settled } from '../git/rerere';
import type { StashFacts } from './planStash';
import type { VersionFacts } from './planVersion';
import { readSkipList, type SkipList } from '../git/blame';
import { type IgnoreFacts, readIgnoring } from '../git/ignoring';
import { type LineEndingFacts, readLineEndings } from '../git/lineEndings';
import { type NamedFacts, readNamed } from '../git/renaming';
import { type PartFacts, readPart } from '../git/part';
import { readSpread, type SpreadFacts } from '../git/spread';
import type { PatchFacts } from '../git/patchFiles';
import { type PastFacts, readPast } from '../git/pastFile';
import { type FilesInTheWay, findFilesInTheWay, NOTHING_IN_THE_WAY } from './filesInTheWay';
import { defaultFolder, type FolderFacts, folderNameProblem } from './planWorktrees';
import { splitRemoteBranch } from './planning';
import { firstRewritten, keepSameMessages } from './rebaseRange';
import { type FolderChoice, setupContext, type SigningFacts } from './setupContext';
import { type AlongFacts, readAlong } from './takeAlong';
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
  platform: NodeJS.Platform;
  /** What core.fsmonitor says now, from any settings file. */
  fsmonitor: string | undefined;
  /** The commit at HEAD, with whether a remote branch contains it. */
  headCommit: (CommitSummary & { published: boolean; body?: string }) | null;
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
  /** The commits to copy, oldest first, and those of them that HEAD already has. */
  copying: { found: CommitSummary[]; present: ReadonlySet<string> } | null;
  /** The commits to revert, newest first, without those that HEAD doesn’t have. */
  reverting: CommitSummary[];
  /** Where a file is in the history. */
  past: PastFacts | null;
  stashFiles: string[];
  stashed: StashFacts | null;
  combining: CombineFacts | null;
  /** What’s different in the target. */
  treeChanges: TreeChange[];
  /** Commits whose parents weren’t downloaded. */
  cutOff: ReadonlySet<string>;
  /** How a shallow clone gets its commits. */
  clone: CloneFacts | null;
  /** Commits a rebase would rewrite, oldest first. */
  range: CommitSummary[];
  /** The commit to split. Then `range` only has the newer ones. */
  split: CommitDetails | null;
  /** What that commit changed in the files to split by lines. */
  splitLines: ReadonlyMap<string, PatchResult>;
  /** Whether a remote branch has any of the commits that get rewritten. */
  rewritesPublished: boolean;
  /** Commits whose “new” message is the one they have. */
  sameMessages?: ReadonlySet<string>;
  /** The recorded action to bring files back from. */
  recovery: { label: string; tree: string; files: FileChange[] } | null;
  /** Conflicted files that still have conflict markers in them. */
  markers: string[];
  /** The changes in the file to choose lines from. */
  lines: PatchResult | null;
  /** The file to settle conflicts in. */
  conflict: { result: ConflictResult; text: string } | null;
  inTheWay: FilesInTheWay;
  /** Uncommitted changes to put aside while the action runs, or null when they aren’t in the way. */
  along: AlongFacts | null;
  /** The files to get from another commit. */
  version: VersionFacts | null;
  ignoring: IgnoreFacts | null;
  /** Commits that “Who changed this?” looks past. */
  skipList: SkipList | null;
  lineEndings: LineEndingFacts | null;
  /** The file or folder to rename or mark. */
  named: NamedFacts | null;
  patch: PatchFacts | null;
  /** What some files of the target would change here. */
  part: PartFacts | null;
  /** Which commits the staged changes belong to. */
  spread: SpreadFacts | null;
  /** What a branch and the original project of a fork don’t have in common, or null before the first fetch. */
  fork: { ahead: number; incoming: CommitList } | null;
  /** Whether the target is on the line of first parents, and didn’t come in with a merge. */
  onMainLine: boolean;
  /** The folder to create or remove. */
  folder: FolderFacts | null;
  /** Files to commit that most servers refuse because of their size. */
  huge: string[];
  submodules: SubmoduleFacts[];
  /** Whether something is where a new submodule goes. */
  newPath: { exists: boolean } | null;
  folders: FolderChoice | null;
  largeFiles: LargeFiles | null;
  /** Committed files that Git LFS would take over. */
  matching: string[];
  hooks: Hooks | null;
  /** Preview text of a hook being re-enabled. */
  hookContent: string | null;
  signing: SigningFacts | null;
  /** All commits that a rebase onto another branch builds again. */
  moving: ReadonlySet<string>;
  /** The last commit to push, and how many newer ones stay. */
  upTo: { commit: CommitSummary; newer: number } | null;
  /** Whether the commits to move include merges. */
  hasMerges: boolean;
  /** Whether Git is set to sign every tag. */
  signsTags: boolean;
  notes: NoteFacts | null;
  /** The file to settle again, when Git filled it in from memory. */
  settled: Settled | null;
  /** The tag to rename. */
  tagFacts: TagFacts | null;
  /** How many solutions to conflicts are remembered. */
  remembered: number;
  remotes: Remote[];
  identity: Identity | null;
  /** Names of settings that this project has on its own, in lower case. */
  ownSettings: ReadonlySet<string>;
  ignored: { path: string; isRepository: boolean }[];
}

export function emptyContext(state: RepoState): PlanContext {
  return {
    state,
    gitVersion: [2, 40, 0],
    platform: process.platform,
    fsmonitor: undefined,
    headCommit: null,
    target: null,
    incoming: NO_COMMITS,
    outgoing: NO_COMMITS,
    predictedConflicts: null,
    orphans: NO_COMMITS,
    unrecoverable: [],
    pick: null,
    copying: null,
    reverting: [],
    past: null,
    stashFiles: [],
    stashed: null,
    combining: null,
    treeChanges: [],
    cutOff: new Set(),
    clone: null,
    range: [],
    split: null,
    splitLines: new Map(),
    rewritesPublished: false,
    recovery: null,
    markers: [],
    lines: null,
    conflict: null,
    inTheWay: NOTHING_IN_THE_WAY,
    along: null,
    version: null,
    ignoring: null,
    skipList: null,
    lineEndings: null,
    named: null,
    patch: null,
    part: null,
    spread: null,
    fork: null,
    onMainLine: false,
    folder: null,
    huge: [],
    submodules: [],
    newPath: null,
    folders: null,
    largeFiles: null,
    matching: [],
    hooks: null,
    hookContent: null,
    signing: null,
    moving: new Set(),
    upTo: null,
    hasMerges: false,
    signsTags: false,
    notes: null,
    settled: null,
    tagFacts: null,
    remembered: 0,
    remotes: [],
    identity: null,
    ownSettings: new Set(),
    ignored: [],
  };
}

export async function buildContext(
  repo: Repository,
  state: RepoState,
  request: OperationRequest,
  maxFileSize: number,
  known: Partial<PlanContext> = {},
): Promise<PlanContext> {
  const context = { ...emptyContext(state), ...known, ...(await setupContext(repo, state, request)), gitVersion: repo.gitVersion };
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

    if (head && ['merge', 'pull', 'push', 'moveBranch'].includes(request.type)) {
      const diverged = !inHead && !containsHead;
      [context.incoming, context.outgoing, context.predictedConflicts] = await Promise.all([
        repo.commits([target, `^${head}`]),
        repo.commits([head, `^${target}`]),
        !diverged ? [] : ['merge', 'pull'].includes(request.type) ? repo.predictConflicts(head, target) : null,
      ]);
    }
  }

  if (isLinesRequest(request)) {
    const file = changedFile(request, state);
    context.lines = await readPatch(repo, file, linesSide(request.type));
    if (request.type === 'discardLines' && file?.kind === 'untracked') {
      context.unrecoverable = (await splitBySize(repo, [file.path], maxFileSize)).skipped;
    }
  }

  switch (request.type) {
    case 'bisectStart':
      if (head && context.target?.inHead) context.outgoing = await repo.commits([head, `^${context.target.oid}`]);
      break;
    case 'addWorktree':
      context.folder = await newFolder(repo, request);
      break;
    case 'removeWorktree':
      context.folder = await existingFolder(repo, request.path);
      if (context.folder?.tree?.branch === null && context.folder.tree.commit) {
        const kept = ['--branches', '--tags', '--remotes', ...(head ? [head] : [])];
        context.orphans = await repo.commits([context.folder.tree.commit, '--not', ...kept]);
      }
      break;
    case 'push': {
      if (head && !summary) context.outgoing = await repo.commits([head, '--not', '--remotes']);
      const last = head && request.upTo ? await repo.find(request.upTo) : null;
      if (!head || !last || !(await repo.isAncestor(last.oid, head))) break;
      const [{ ahead: newer }, outgoing] = await Promise.all([
        repo.distance(head, last.oid),
        repo.commits([last.oid, ...(summary ? [`^${summary.oid}`] : ['--not', '--remotes'])]),
      ]);
      context.upTo = { commit: last, newer };
      context.outgoing = outgoing;
      break;
    }
    case 'deleteBranch': {
      const ref = findRef(state, 'local', request.branch);
      if (ref) context.orphans = await repo.commits(orphanQuery([ref], state.head.oid));
      break;
    }
    case 'deleteBranches': {
      const chosen = new Set(request.branches);
      const refs = state.refs.filter((ref) => ref.kind === 'local' && chosen.has(ref.name));
      if (refs.length === 0) break;
      const kept = state.refs.filter((ref) => ref.kind === 'local' && !chosen.has(ref.name));
      // Names of many branches don’t fit in a command on Windows, so they go through standard input.
      const stdin = [...refs.map((ref) => ref.oid), ...kept.map((ref) => `^${ref.oid}`), ''].join('\n');
      context.orphans = await repo.commits(['--stdin', '--not', '--tags', '--remotes', ...(head ? [head] : [])], 20, stdin);
      break;
    }
    case 'deleteTag': {
      const ref = findRef(state, 'tag', request.tag);
      if (ref) context.orphans = await repo.commits(orphanQuery([ref], state.head.oid));
      break;
    }
    case 'deleteRemoteBranch': {
      const ref = findRef(state, 'remote', request.branch);
      if (ref) context.orphans = await repo.commits(orphanQuery([ref], state.head.oid));
      break;
    }
    case 'removeRemote': {
      const refs = state.refs.filter((ref) => ref.kind === 'remote' && splitRemoteBranch(state, ref.name)?.remote === request.remote);
      if (refs.length > 0) context.orphans = await repo.commits(orphanQuery(refs, state.head.oid));
      break;
    }
    case 'moveBranch': {
      const branch = state.head.branch && findRef(state, 'local', state.head.branch);
      if (!head || !summary || !branch) break;
      const left = [head, `^${summary.oid}`];
      const [kept, notPublished] = await Promise.all([
        repo.commits(orphanQuery([branch], summary.oid)),
        repo.commits([...left, '--not', '--remotes'], 1),
      ]);
      context.orphans = kept;
      context.rewritesPublished = notPublished.total < context.outgoing.total;
      break;
    }
    case 'spreadChanges':
      if (head && state.staged.length > 0 && state.conflicted.length === 0) context.spread = await readSpread(repo, state, request);
      break;
    case 'updateFork': {
      const [mine, theirs] = [findRef(state, 'local', request.branch), findRef(state, 'remote', `${request.from}/${request.branch}`)];
      if (!mine || !theirs) break;
      const [{ ahead }, incoming] = await Promise.all([repo.distance(mine.oid, theirs.oid), repo.commits([theirs.oid, `^${mine.oid}`])]);
      context.fork = { ahead, incoming };
      break;
    }
    case 'pull':
    case 'merge': {
      if (!head || !summary || request.strategy !== 'rebase') break;
      const own = [head, `^${summary.oid}`];
      const [notPublished, merges, moving] = await Promise.all([
        repo.commits([...own, '--not', '--remotes'], 1),
        repo.commits(['--merges', ...own], 1),
        repo.read(['rev-list', ...own]),
      ]);
      context.moving = new Set(moving.stdout.split('\n').filter(Boolean));
      context.rewritesPublished = notPublished.total < context.outgoing.total;
      context.hasMerges = merges.total > 0;
      break;
    }
    case 'createBranch':
      // A branch that starts at or after the current commit keeps what’s there.
      if (request.checkout && context.target && !context.target.containsHead) context.orphans = await leftBehindDetached(repo, state);
      break;
    case 'switchBranch':
    case 'trackBranch':
    case 'checkoutCommit':
    case 'getPullRequest':
      context.orphans = await leftBehindDetached(repo, state);
      break;
    case 'cherryPick':
      if (head && summary && !context.target!.inHead) {
        // The first commit of a repository has no parent to compare with.
        context.pick = summary.parents[0] ? await repo.predictPick(head, summary.oid, summary.parents[0]) : null;
      }
      break;
    case 'pickFiles': {
      if (!head || !summary) break;
      const { files } = await repo.commit(summary.oid);
      context.part = await readPart(repo, state, { commit: summary.oid, parent: summary.parents[0], files, chosen: request.paths, reverse: request.reverse });
      break;
    }
    case 'copyCommits':
      if (head && request.commits.length > 0) context.copying = await commitsToCopy(repo, head, request.commits);
      break;
    case 'revertCommits':
      if (head && request.commits.length > 0) context.reverting = await commitsToRevert(repo, head, request.commits);
      break;
    case 'removeFromHistory': {
      const path = cleanPath(request.path);
      if (!head || pathProblem(path)) break;
      const past = await readPast(repo, { head, stashes: state.stashes, worktrees: state.worktrees }, path);
      context.past = past;
      const [items, ignoring] = await Promise.all([
        past.changes.length > 0 ? repo.commits(['--no-walk=unsorted', ...past.changes.slice(0, 20)]) : NO_COMMITS,
        request.ignore ? readIgnoring(repo, past.folder ? `${path}/` : path, true) : null,
      ]);
      context.outgoing = { items: items.items, total: past.changes.length };
      context.ignoring = ignoring;
      break;
    }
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
    case 'takeStashed':
    case 'branchFromStash': {
      const { stash } = request;
      if (!head || !state.stashes.some(({ oid }) => oid === stash)) break;
      const chosen = untrackedPaths(state.unstaged).filter((path) => request.type === 'takeStashed' && request.paths.includes(path));
      const [files, facts, { skipped }] = await Promise.all([
        repo.stashFiles(stash),
        readStashed(repo, stash, request.type === 'takeStashed' ? request.paths : []),
        splitBySize(repo, chosen, maxFileSize),
      ]);
      [context.stashFiles, context.stashed, context.unrecoverable] = [files, facts, skipped];
      if (request.type === 'branchFromStash') context.orphans = await leftBehindDetached(repo, state);
      break;
    }
    case 'goBack':
      if (!head || !summary || !context.target!.inHead) break;
      [context.outgoing, context.treeChanges] = await Promise.all([
        repo.commits([head, `^${summary.oid}`]),
        diffTrees(repo, head, summary.oid),
      ]);
      break;
    case 'combineCommits': {
      if (!head || !summary || !context.target!.inHead) break;
      [context.combining, context.outgoing, context.onMainLine] = await Promise.all([
        readCombining(repo, head, summary),
        repo.commits([head, ...summary.parents.map((parent) => `^${parent}`)]),
        isOnMainLine(repo, head, summary),
      ]);
      break;
    }
    case 'getFullHistory':
      if (state.shallow) context.clone = await readClone(repo, state);
      break;
    case 'rebase': {
      if (!head) break;
      const { items } = await repo.commits([head, ...(request.base ? [`^${request.base}`] : [])], MAX_REBASE + 1);
      context.range = items.reverse();
      context.sameMessages = await readSameMessages(repo, request.items, new Set(context.range.map((commit) => commit.oid)));
      const first = firstRewritten(keepSameMessages(request.items, context.sameMessages), context.range);
      const oldest = context.range[first];
      context.rewritesPublished = oldest !== undefined && (await repo.isPublished(oldest.oid));
      break;
    }
    case 'splitCommit': {
      if (!head || !summary || !context.target!.inHead) break;
      const [details, newer] = await Promise.all([
        repo.commit(summary.oid),
        repo.commits([head, `^${summary.oid}`], MAX_REBASE + 1),
      ]);
      context.split = details;
      if (summary.parents.length < 2) {
        const file = (path: string) => details.files.find((candidate) => candidate.path === path);
        const read = async ({ path }: ChosenLines) => [path, await readCommitPatch(repo, summary.oid, file(path))] as const;
        context.splitLines = new Map(await Promise.all((request.lines ?? []).map(read)));
      }
      context.range = newer.items.reverse();
      context.rewritesPublished = details.published;
      break;
    }
    case 'changeAuthor':
    case 'addToCommit': {
      if (!head || !summary || !context.target!.inHead) break;
      const [newer, published] = await Promise.all([
        repo.commits([head, `^${summary.oid}`], MAX_REBASE + 1),
        repo.isPublished(summary.oid),
      ]);
      context.range = newer.items.reverse();
      context.rewritesPublished = published;
      break;
    }
    case 'moveCommits': {
      if (!head || !summary || !context.target!.inHead) break;
      // A root commit has no parent and is always refused by planMoveCommits; avoid walking the entire history.
      if (summary.parents.length === 0) {
        context.onMainLine = true;
        break;
      }
      const own = [head, `^${summary.parents[0]}`];
      const [moving, notPublished, line] = await Promise.all([
        repo.commits(own),
        repo.commits([...own, '--not', '--remotes'], 1),
        isOnMainLine(repo, head, summary),
      ]);
      context.outgoing = moving;
      context.rewritesPublished = notPublished.total < moving.total;
      context.onMainLine = line;
      break;
    }
    case 'fixLineEndings':
      if (head) context.lineEndings = await readLineEndings(repo);
      break;
    case 'renameFile':
    case 'setRunnable': {
      const [path, to] = [cleanPath(request.path), request.type === 'renameFile' ? cleanPath(request.to) : null];
      if (!pathProblem(path) && (to === null || !pathProblem(to))) context.named = await readNamed(repo, path, to);
      break;
    }
    case 'ignore':
      context.ignoring = await readIgnoring(repo, request.path, request.shared);
      break;
    case 'skipInBlame':
      context.skipList = await readSkipList(repo);
      break;
    case 'takeVersion': {
      if (!summary) break;
      const untracked = untrackedPaths(state.unstaged).filter((path) => request.paths.includes(path));
      const [version, { skipped }] = await Promise.all([
        readVersion(repo, summary.oid, request.paths),
        splitBySize(repo, untracked, maxFileSize),
      ]);
      context.version = version;
      context.unrecoverable = skipped;
      break;
    }
    case 'resolvePlaces':
      context.conflict = await readConflict(repo, state.conflicted.find((file) => file.path === request.path));
      break;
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
  if (state.shallow) context.cutOff = await repo.cutOff();
  [context.inTheWay, context.along] = await Promise.all([
    findFilesInTheWay(repo, request, context, maxFileSize),
    readAlong(repo, request, context),
  ]);
  return context;
}

/** Commits that only a checkout without a branch holds on to. */
async function leftBehindDetached(repo: Repository, { head }: RepoState): Promise<CommitList> {
  if (!head.oid || head.branch !== null) return NO_COMMITS;
  return repo.commits([head.oid, '--not', '--branches', '--tags', '--remotes']);
}

/** Whether a commit is on the line of first parents, and didn’t come in with a merge. */
async function isOnMainLine(repo: Repository, head: string, commit: CommitSummary): Promise<boolean> {
  // Everything on that line from the commit on. The last one is the commit itself.
  const { stdout } = await repo.read(['rev-list', '--first-parent', head, ...commit.parents.map((parent) => `^${parent}`)]);
  return stdout.trim().split('\n').at(-1) === commit.oid;
}

async function readStashed(repo: Repository, stash: string, paths: string[]): Promise<StashFacts> {
  const env = { GIT_LITERAL_PATHSPECS: '1' };
  const [{ paths: untracked }, version, changed] = await Promise.all([
    repo.stashedNew(stash),
    paths.length > 0 ? readVersion(repo, stash, paths) : null,
    paths.length > 0 ? repo.read(['diff', '--name-only', '-z', '--no-renames', stash, '--', ...paths], { env }) : null,
  ]);
  const here = await mapLimit(untracked, 32, (path) => lstat(join(repo.root, path)).then(() => true, () => false));
  const existing = untracked.filter((_, index) => here[index]);
  const tracked = existing.length > 0 ? new Set((await repo.read(['ls-files', '-z'])).stdout.split('\0')) : new Set<string>();
  return {
    different: changed?.stdout.split('\0').filter(Boolean) ?? [],
    untracked,
    unavailable: paths.filter((path) => !version!.present.includes(path) && !untracked.includes(path)),
    occupied: existing.filter((path) => !tracked.has(path)),
  };
}

/** New folders go next to the one the repository was created in. */
async function newFolder(repo: Repository, request: { branch: string; folder: string }): Promise<FolderFacts | null> {
  const main = (await listWorktrees(repo))[0];
  if (!main) return null;
  const name = request.folder.trim() || defaultFolder(main.name.replace(/\.git$/, ''), request.branch);
  if (folderNameProblem(name)) return null;
  // Git writes paths with forward slashes on every system, and so do the commands we show.
  const path = `${main.path.slice(0, main.path.lastIndexOf('/'))}/${name}`;
  return { path, exists: await exists(path), tree: null, changes: [], ignored: [], inProgress: null };
}

async function existingFolder(repo: Repository, path: string): Promise<FolderFacts | null> {
  const tree = (await listWorktrees(repo)).find((candidate) => candidate.path === path);
  if (!tree) return null;
  const facts = { path, exists: !tree.missing, tree, changes: [], ignored: [], inProgress: null };
  if (tree.missing || tree.current || tree.main) return facts;
  const other = await repo.at(path);
  const [status, inProgress, ignored, kept] = await Promise.all([other.status(), other.inProgress(), other.ignored(), other.kept()]);
  // Git doesn’t count changes that someone keeps to themselves, and would delete them.
  const changes = [...[...status.staged, ...status.unstaged, ...status.conflicted].map((file) => file.path), ...kept];
  return { ...facts, changes: [...new Set(changes)], ignored, inProgress };
}

async function commitsToCopy(repo: Repository, head: string, commits: readonly string[]): Promise<PlanContext['copying']> {
  const [{ items }, missing] = await Promise.all([
    repo.commits(['--ignore-missing', '--no-walk=unsorted', ...commits], commits.length),
    // Dates can be wrong, so go by which commit builds on which.
    repo.read(['rev-list', '--topo-order', '--reverse', '--ignore-missing', ...commits, `^${head}`]),
  ]);
  const order = new Map(missing.stdout.split('\n').map((oid, index) => [oid, index]));
  const position = ({ oid }: CommitSummary) => order.get(oid) ?? -1;
  return {
    found: items.sort((a, b) => position(a) - position(b)),
    present: new Set(commits.filter((oid) => !order.has(oid))),
  };
}

/** What a commit has under these names, and which of those files are different now. */
async function readVersion(repo: Repository, commit: string, paths: string[]): Promise<VersionFacts> {
  const env = { GIT_LITERAL_PATHSPECS: '1' };
  const [tree, unstaged, staged, tracked] = await Promise.all([
    repo.read(['ls-tree', '-r', '-z', commit, '--', ...paths], { env }),
    repo.read(['diff', '--name-only', '-z', '--no-renames', commit, '--', ...paths], { env }),
    repo.read(['diff', '--cached', '--name-only', '-z', '--no-renames', commit, '--', ...paths], { env }),
    repo.read(['ls-files', '-z', '--', ...paths], { env }),
  ]);
  const entries = tree.stdout.split('\0').flatMap((entry) => {
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    return tab !== -1 && paths.includes(path) ? [{ mode: entry.slice(0, 6), path }] : [];
  });
  return {
    present: entries.filter(({ mode }) => mode !== SUBMODULE).map(({ path }) => path),
    submodules: entries.filter(({ mode }) => mode === SUBMODULE).map(({ path }) => path),
    different: [...new Set([...unstaged.stdout.split('\0'), ...staged.stdout.split('\0')].filter(Boolean))],
    tracked: tracked.stdout.split('\0').filter(Boolean),
  };
}

/** Commits that nothing holds on to anymore once these refs are gone. */
function orphanQuery(refs: readonly Ref[], head: string | null): string[] {
  const kept = (['local', 'tag', 'remote'] as const).flatMap((kind) => [
    // Git compares with the short name here. Some versions use the full one, so give it both.
    ...refs.filter((ref) => ref.kind === kind).flatMap((ref) => [`--exclude=${ref.name}`, `--exclude=${ref.fullName}`]),
    { local: '--branches', tag: '--tags', remote: '--remotes' }[kind],
  ]);
  return [...refs.map((ref) => ref.fullName), '--not', ...kept, ...(head ? [head] : [])];
}

function targetRevision(state: RepoState, request: OperationRequest): string | null {
  switch (request.type) {
    case 'merge':
      return findMergeable(state, request.source)?.fullName ?? null;
    case 'pull':
    case 'push':
      return state.head.upstream && !state.head.upstreamGone ? upstreamRef(state)?.fullName ?? null : null;
    case 'updateFork':
      // Another branch doesn’t touch any file.
      return state.head.branch === request.branch ? (findRef(state, 'remote', `${request.from}/${request.branch}`)?.fullName ?? null) : null;
    case 'createBranch':
      // Git takes a short name for the tag when a branch has it too, so it gets the full one.
      return request.startPoint ? (findStart(state, request.startPoint)?.fullName ?? request.startPoint) : state.head.oid;
    case 'revert':
    case 'cherryPick':
    case 'pickFiles':
    case 'skipInBlame':
    case 'checkoutCommit':
    case 'moveBranch':
    case 'splitCommit':
    case 'createTag':
    case 'takeVersion':
    case 'changeAuthor':
    case 'goBack':
    case 'combineCommits':
    case 'setNote':
      return request.commit;
    case 'branchFromStash':
      return state.stashes.some(({ oid }) => oid === request.stash) ? `${request.stash}^1` : null;
    case 'addToCommit':
    case 'moveCommits':
      return request.commit || null;
    case 'bisectStart':
      return knownVersion(state, request.good.trim());
    default:
      return null;
  }
}

/** People can type a branch, a tag or the start of a commit ID, but not every way Git has to name one. */
function knownVersion(state: RepoState, name: string): string | null {
  const ref = state.refs.find((candidate) => candidate.name === name);
  if (ref) return ref.oid;
  return isObjectId(name) || /^[0-9a-f]{4,}$/i.test(name) ? name : null;
}

export function findRef(state: RepoState, kind: Ref['kind'], name: string): Ref | null {
  return state.refs.find((ref) => ref.kind === kind && ref.name === name) ?? null;
}

export function findMergeable(state: RepoState, name: string): Ref | null {
  return findRef(state, 'local', name) ?? findRef(state, 'remote', name);
}

/** Opening the message of a commit and closing it again must not build that commit anew. */
async function readSameMessages(repo: Repository, items: readonly RebaseItem[], known: ReadonlySet<string>): Promise<Set<string>> {
  const renamed = items.filter(({ action, commit, message }) => action === 'reword' && message?.trim() && known.has(commit));
  const same = await mapLimit(renamed, 4, async ({ commit, message }) => (await repo.message(commit)).trim() === message!.trim());
  return new Set(renamed.filter((_, index) => same[index]).map(({ commit }) => commit));
}

/** What a new branch starts from, when that has a name. A short name means a branch before a tag. */
export function findStart(state: RepoState, startPoint: string): Ref | null {
  return state.refs.find((ref) => ref.fullName === startPoint) ?? findMergeable(state, startPoint) ?? findRef(state, 'tag', startPoint);
}

export function upstreamRef(state: RepoState): Ref | null {
  return state.head.upstream ? findRef(state, 'remote', state.head.upstream) : null;
}
