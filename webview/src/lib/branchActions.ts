import type { Ref, RepoState, WebsiteInfo, Worktree } from '../../../src/shared/types';
import type { IconName } from '../components/Icon';
import type { Tools } from './commitActions';
import { currentVersion } from './format';

/** What can be done with a branch or a tag, for the buttons next to it and for its menu. */

export interface BranchFacts {
  repo: RepoState;
  branch: Ref;
  current: boolean;
  /** Another folder that has this branch open. */
  elsewhere: Worktree | null;
  /** Behind its remote branch, with nothing of its own. */
  canUpdate: boolean;
  /** Set when the branch has a page there. */
  website: WebsiteInfo | null;
  /** Remote branches to link it to. */
  upstreams: readonly string[];
  /** The remote branch with the same name, which is most often the right one. */
  sameName: string | null;
}

export interface BranchAction {
  id: string;
  icon: IconName;
  /** For the button. */
  label(facts: BranchFacts): string;
  applies(facts: BranchFacts): boolean;
  run(facts: BranchFacts, tools: Tools): void;
  whileBusy?: true;
}

export function withoutRemote(repo: RepoState, ref: Ref): string {
  const remote = repo.remotes.find((name) => ref.name.startsWith(`${name}/`));
  return remote ? ref.name.slice(remote.length + 1) : ref.name;
}

/** Names of branches that are on a remote, as your own would be called. */
export function namesOnRemote(repo: RepoState): ReadonlySet<string> {
  return new Set(repo.refs.filter((ref) => ref.kind === 'remote').map((ref) => withoutRemote(repo, ref)));
}

export function branchFacts(
  repo: RepoState,
  branch: Ref,
  {
    website,
    onRemote,
    chooseUpstream = false,
  }: {
    website: WebsiteInfo | null;
    onRemote: ReadonlySet<string>;
    /** Lists the remote branches, which only the sidebar in Expert mode offers. */
    chooseUpstream?: boolean;
  },
): BranchFacts {
  const local = branch.kind === 'local';
  const current = local && branch.name === repo.head.branch;
  const elsewhere = local ? (repo.worktrees.find((tree) => tree.branch === branch.name && !tree.current) ?? null) : null;
  const linked = branch.upstream !== undefined && !branch.upstreamGone;
  const remotes = chooseUpstream && local ? repo.refs.filter((ref) => ref.kind === 'remote') : [];
  return {
    repo,
    branch,
    current,
    elsewhere,
    canUpdate: local && !current && !elsewhere && linked && (branch.behind ?? 0) > 0 && (branch.ahead ?? 0) === 0,
    // The host refuses those that aren’t on a remote, so only offer the ones that look pushed.
    website: website?.available && (!local || onRemote.has(branch.name) || linked) ? website : null,
    upstreams: remotes.map((ref) => ref.name),
    sameName: remotes.find((ref) => withoutRemote(repo, ref) === branch.name)?.name ?? null,
  };
}

const isLocal = ({ branch }: BranchFacts) => branch.kind === 'local';
/** Your own branch, which no folder has open. */
const free = (facts: BranchFacts) => isLocal(facts) && !facts.current && !facts.elsewhere;
const linkedTo = ({ branch }: BranchFacts) => (branch.upstream && !branch.upstreamGone ? branch.upstream : null);

export const BRANCH_ACTIONS: readonly BranchAction[] = [
  {
    id: 'switch',
    icon: 'branch',
    label: ({ branch }) => `Switch to ${branch.name}`,
    applies: free,
    run: ({ branch }, { start }) => void start({ type: 'switchBranch', branch: branch.name }),
  },
  {
    id: 'track',
    icon: 'remote',
    label: ({ branch }) => `Work on ${branch.name}`,
    applies: (facts) => !isLocal(facts),
    run: ({ branch }, { start }) => void start({ type: 'trackBranch', remoteBranch: branch.name }),
  },
  {
    id: 'newBranch',
    icon: 'branch',
    label: ({ branch }) => `New branch from ${branch.name}`,
    applies: () => true,
    run: ({ branch }, { start }) => void start({ type: 'createBranch', name: '', startPoint: branch.fullName, checkout: true }),
  },
  {
    id: 'update',
    icon: 'pull',
    label: ({ branch }) => `Update ${branch.name} without switching to it`,
    applies: ({ canUpdate }) => canUpdate,
    run: ({ branch }, { start }) => void start({ type: 'updateBranch', branch: branch.name }),
  },
  {
    id: 'openWebsite',
    whileBusy: true,
    icon: 'code:link-external',
    label: ({ branch, website }) => `Open ${branch.name} on ${website?.name ?? 'the website'}`,
    applies: ({ website }) => website !== null,
    run: ({ branch }, { client, report }) =>
      void client.request('openWebsite', { target: { kind: 'branch', ref: branch.fullName } }).catch(report),
  },
  {
    id: 'copyLink',
    whileBusy: true,
    icon: 'code:clippy',
    label: ({ branch }) => `Copy link to ${branch.name}`,
    applies: ({ website }) => website !== null,
    run: ({ branch }, { client, report }) =>
      void client.request('copyLink', { target: { kind: 'branch', ref: branch.fullName } }).catch(report),
  },
  {
    id: 'compare',
    whileBusy: true,
    icon: 'code:git-compare',
    label: ({ branch }) => `Compare ${branch.name} with the current branch`,
    applies: ({ current, repo }) => !current && currentVersion(repo.head) !== null,
    run: ({ branch, repo }, { client, report }) =>
      void client.request('openCompare', { left: currentVersion(repo.head)!, right: branch.fullName }).catch(report),
  },
  {
    id: 'merge',
    icon: 'merge',
    label: ({ branch }) => `Merge ${branch.name} into the current branch`,
    applies: ({ current }) => !current,
    run: ({ branch }, { start }) => void start({ type: 'merge', source: branch.name, strategy: 'auto' }),
  },
  {
    id: 'worktree',
    icon: 'worktree',
    label: ({ branch }) => `Open ${branch.name} in its own folder`,
    applies: free,
    run: ({ branch }, { start }) => void start({ type: 'addWorktree', branch: branch.name, create: false, folder: '' }),
  },
  {
    id: 'setUpstream',
    icon: 'code:link',
    label: ({ branch }) => `Choose the remote branch for ${branch.name}`,
    applies: ({ upstreams }) => upstreams.length > 0,
    run: (facts, { start }) =>
      void start(
        { type: 'setUpstream', branch: facts.branch.name, upstream: linkedTo(facts) ?? facts.sameName },
        { upstreams: facts.upstreams },
      ),
  },
  {
    id: 'rename',
    icon: 'code:edit',
    label: ({ branch }) => `Rename ${branch.name}`,
    applies: isLocal,
    run: ({ branch }, { start }) => void start({ type: 'renameBranch', from: branch.name, to: branch.name }),
  },
  {
    id: 'delete',
    icon: 'code:trash',
    label: ({ branch }) => `Delete ${branch.name}`,
    applies: free,
    run: ({ branch }, { start }) => void start({ type: 'deleteBranch', branch: branch.name, force: false }),
  },
  {
    id: 'deleteRemote',
    icon: 'code:trash',
    label: ({ branch }) => `Delete ${branch.name} on the remote`,
    applies: (facts) => !isLocal(facts),
    run: ({ branch }, { start }) => void start({ type: 'deleteRemoteBranch', branch: branch.name }),
  },
];

export const branchAction = (id: string) => BRANCH_ACTIONS.find((action) => action.id === id)!;

export function branchContext({ repo, branch, current, elsewhere, canUpdate, website }: BranchFacts): Record<string, string | boolean> {
  return {
    webviewSection: 'branch',
    preventDefaultContextMenuItems: true,
    gitplexRef: branch.fullName,
    gitplexRemote: branch.kind === 'remote',
    gitplexCurrent: current,
    gitplexElsewhere: elsewhere !== null,
    gitplexCanUpdate: canUpdate,
    gitplexHasHead: currentVersion(repo.head) !== null,
    gitplexWeb: website !== null,
  };
}

export interface TagFacts {
  repo: RepoState;
  tag: Ref;
}

export interface TagAction {
  id: string;
  run(facts: TagFacts, tools: Tools): void;
}

export const TAG_ACTIONS: readonly TagAction[] = [
  {
    id: 'newBranch',
    run: ({ tag }, { start }) => void start({ type: 'createBranch', name: '', startPoint: tag.fullName, checkout: true }),
  },
  {
    id: 'delete',
    run: ({ repo, tag }, { start }) =>
      void start({ type: 'deleteTag', tag: tag.name, ...(repo.remotes.length > 0 ? { onRemote: false } : {}) }),
  },
];

export const tagAction = (id: string) => TAG_ACTIONS.find((action) => action.id === id)!;

export function tagContext(tag: Ref): Record<string, string | boolean> {
  return { webviewSection: 'tag', preventDefaultContextMenuItems: true, gitplexRef: tag.fullName };
}
