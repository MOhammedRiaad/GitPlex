import type { CommitDetails, CommitSummary, RepoState } from '../../../src/shared/types';
import type { IconName } from '../components/Icon';
import type { HostClient } from './client';
import { combinedMessage, currentVersion, goBackMessage, partlyRevertedMessage } from './format';
import type { useOperations } from './operations';

/** What can be done with a commit, for the buttons of its details and for its menu. */

/** What decides whether something can be done. */
export interface CommitFacts {
  repo: RepoState;
  oid: string;
  parents: number;
  /** Null when the loaded commits don’t say. */
  inHead: boolean | null;
  editable: boolean;
  expert: boolean;
  website: boolean;
  /** How many files it changes, and whether it’s on a remote. Only known with its details. */
  files?: number;
  published?: boolean;
  /** How many commits there are from this one to the newest, along the main line. */
  sinceCount?: number;
}

export interface CommitData extends CommitFacts {
  commit: CommitSummary;
  /** Null until they were read. Only the actions that say so need them. */
  details: CommitDetails | null;
  /** This commit and the newer ones, newest first, when they can be edited. */
  line: CommitSummary[] | null;
  sinceThen: CommitSummary[] | null;
  /** The name of the website. */
  server: string | null;
}

export type Tools = Pick<ReturnType<typeof useOperations>, 'start' | 'report'> & { client: HostClient };

export interface CommitAction {
  id: string;
  icon: IconName | ((data: CommitData) => IconName);
  label(data: CommitData): string;
  title?(data: CommitData): string;
  applies(facts: CommitFacts): boolean;
  run(data: CommitData, tools: Tools): void;
  needsDetails?: true;
  /** Changes nothing, so it can be done while something else runs. */
  whileBusy?: true;
  /** Shown without opening “More actions”. */
  main?: true;
}

const isHead = ({ oid, repo }: CommitFacts) => oid === repo.head.oid;
const inHistory = (facts: CommitFacts) => facts.inHead !== false;
const older = (facts: CommitFacts) => inHistory(facts) && !isHead(facts);
const message = ({ subject, body }: CommitDetails) => [subject, body].filter(Boolean).join('\n\n');

const newestFirst = (line: CommitSummary[]) => ({ base: line.at(-1)!.parents[0] ?? null, commits: [...line].reverse() });

function edit({ oid, line }: CommitData, { start }: Tools, stopHere = false) {
  const { base, commits } = newestFirst(line!);
  const items = commits.map((item) => ({ commit: item.oid, action: stopHere && item.oid === oid ? ('edit' as const) : ('pick' as const) }));
  void start({ type: 'rebase', base, items }, { commits: line! });
}

export const COMMIT_ACTIONS: readonly CommitAction[] = [
  {
    id: 'newBranch',
    main: true,
    icon: 'branch',
    label: () => 'New branch here',
    applies: () => true,
    run: ({ oid }, { start }) => void start({ type: 'createBranch', name: '', startPoint: oid, checkout: true }),
  },
  {
    id: 'revert',
    main: true,
    icon: 'revert',
    label: () => 'Revert commit',
    applies: inHistory,
    run: ({ oid }, { start }) => void start({ type: 'revert', commit: oid }),
  },
  {
    id: 'cherryPick',
    main: true,
    icon: 'copy-commit',
    label: ({ repo }) => `Copy to ${repo.head.branch ?? 'the current commit'}`,
    applies: ({ inHead }) => inHead !== true,
    run: ({ oid }, { start }) => void start({ type: 'cherryPick', commit: oid }),
  },
  {
    id: 'edit',
    main: true,
    icon: 'edit-commits',
    label: (data) => (isHead(data) ? 'Edit commit' : `Edit from here (${data.line!.length} commits)`),
    applies: ({ editable }) => editable,
    run: (data, tools) => edit(data, tools),
  },
  {
    id: 'changeMessage',
    main: true,
    needsDetails: true,
    icon: 'code:edit',
    label: () => 'Change its message',
    applies: ({ editable }) => editable,
    run: ({ oid, line, details }, { start }) => {
      const { base, commits } = newestFirst(line!);
      const items = commits.map((item) =>
        item.oid === oid ? { commit: oid, action: 'reword' as const, message: message(details!) } : { commit: item.oid, action: 'pick' as const },
      );
      void start({ type: 'rebase', base, items }, { commits: line! });
    },
  },
  {
    id: 'uncommit',
    main: true,
    icon: 'undo',
    label: () => 'Take back commit',
    applies: isHead,
    run: (_data, { start }) => void start({ type: 'uncommit' }),
  },
  {
    id: 'tag',
    icon: 'code:tag',
    label: () => 'Tag this commit',
    applies: () => true,
    run: ({ oid }, { start }) => void start({ type: 'createTag', name: '', commit: oid, message: '' }),
  },
  {
    id: 'split',
    needsDetails: true,
    icon: 'split-commit',
    label: () => 'Split this commit',
    applies: ({ editable, files }) => editable && files !== 0,
    run: ({ oid, details }, { start }) =>
      void start({ type: 'splitCommit', commit: oid, paths: [], first: '', second: message(details!) }, { files: details!.files }),
  },
  {
    id: 'pickFiles',
    needsDetails: true,
    // Taking back files is the same idea as reverting, and copying them as copying.
    icon: ({ inHead }) => (inHead ? 'revert' : 'copy-commit'),
    label: ({ inHead }) => (inHead ? 'Revert only some files' : 'Copy only some files'),
    title: ({ inHead }) => (inHead ? 'Takes back what this commit did, but only in the files you choose' : 'Makes the same changes, but only in the files you choose'),
    applies: ({ files }) => (files ?? 0) > 1,
    run: ({ oid, details }, { start }) => {
      const { inHead, files } = details!;
      void start(
        { type: 'pickFiles', commit: oid, paths: [], reverse: inHead, as: 'commit', message: inHead ? partlyRevertedMessage(details!) : message(details!) },
        { files },
      );
    },
  },
  {
    id: 'stopHere',
    icon: 'code:debug-pause',
    label: () => 'Stop here to change files',
    title: () => 'Goes back to this commit so that you can change its files, and then builds the newer ones again',
    applies: (facts) => facts.editable && !isHead(facts),
    run: (data, tools) => edit(data, tools, true),
  },
  {
    id: 'combine',
    needsDetails: true,
    icon: 'combine-commits',
    label: () => 'Combine from here to now',
    title: () => 'Turns this commit and every newer one into a single commit',
    applies: older,
    run: ({ oid, details, line }, { start }) => void start({ type: 'combineCommits', commit: oid, message: combinedMessage(details!, line) }),
  },
  {
    id: 'revertFromHere',
    icon: 'revert',
    label: () => 'Revert from here to now',
    title: () => 'Takes back this commit and newer ones, with new commits that do the opposite',
    applies: ({ sinceCount }) => (sinceCount ?? 0) > 1,
    run: ({ sinceThen }, { start }) =>
      void start({ type: 'revertCommits', commits: sinceThen!.map((item) => item.oid) }, { commits: sinceThen! }),
  },
  {
    id: 'goBack',
    icon: 'code:history',
    label: () => 'Go back to this version',
    title: () => 'Makes your files the same as here, with a new commit',
    applies: older,
    run: ({ commit }, { start }) => void start({ type: 'goBack', commit: commit.oid, message: goBackMessage(commit) }),
  },
  {
    id: 'pushUpTo',
    icon: 'push',
    label: () => 'Push up to here',
    title: () => 'Uploads this commit and older ones, and keeps newer ones on your computer',
    applies: (facts) =>
      facts.inHead === true && !isHead(facts) && facts.published === false && facts.repo.head.branch !== null && facts.repo.remotes.length > 0,
    run: ({ oid }, { start }) => void start({ type: 'push', force: false, upTo: oid }),
  },
  {
    id: 'changeAuthor',
    icon: 'code:account',
    label: () => 'Change the author',
    applies: (facts) => facts.editable || isHead(facts),
    run: ({ oid, line, commit }, { start }) =>
      void start({ type: 'changeAuthor', commit: oid, name: '', email: '', newer: false }, { commits: line ?? [commit] }),
  },
  {
    id: 'moveCommits',
    icon: 'branch',
    label: () => 'Move to a new branch',
    title: () => 'Moves this commit and every newer one',
    applies: (facts) => inHistory(facts) && facts.repo.head.branch !== null && facts.parents > 0,
    run: ({ oid }, { start }) => void start({ type: 'moveCommits', commit: oid, name: '' }),
  },
  {
    id: 'savePatch',
    icon: 'code:export',
    label: () => 'Save as a patch',
    title: () => 'A file that someone else can add to their copy of the project',
    applies: ({ parents }) => parents < 2,
    run: ({ oid }, { client, report }) => void client.request('savePatch', { source: { last: oid, after: null } }).catch(report),
  },
  {
    id: 'openWebsite',
    whileBusy: true,
    icon: 'code:link-external',
    label: ({ server }) => `Open on ${server ?? 'the website'}`,
    applies: ({ website }) => website,
    run: ({ oid }, { client, report }) => void client.request('openWebsite', { target: { kind: 'commit', commit: oid } }).catch(report),
  },
  {
    id: 'copyLink',
    whileBusy: true,
    icon: 'code:link',
    label: () => 'Copy link',
    applies: ({ website }) => website,
    run: ({ oid }, { client, report }) => void client.request('copyLink', { target: { kind: 'commit', commit: oid } }).catch(report),
  },
  {
    id: 'saveArchive',
    icon: 'code:file-zip',
    label: () => 'Save as a zip file',
    title: () => 'All files as they were at this commit, without the history',
    applies: () => true,
    run: ({ oid }, { client, report }) => void client.request('saveArchive', { commit: oid }).catch(report),
  },
  {
    id: 'addToCommit',
    icon: 'add-to-commit',
    label: () => 'Add staged changes to it',
    applies: (facts) => facts.inHead === true && !isHead(facts) && facts.repo.staged.length > 0,
    run: ({ oid }, { start }) => void start({ type: 'addToCommit', commit: oid }),
  },
  {
    id: 'search',
    whileBusy: true,
    icon: 'code:search',
    label: () => 'Search its files',
    title: () => 'Finds text in the files as they were at this commit',
    applies: () => true,
    run: ({ oid }, { client, report }) => void client.request('openSearch', { version: oid }).catch(report),
  },
  {
    id: 'compare',
    whileBusy: true,
    icon: 'code:git-compare',
    label: ({ repo }) => `Compare with ${repo.head.branch ?? 'the current commit'}`,
    applies: (facts) => !isHead(facts) && currentVersion(facts.repo.head) !== null,
    run: ({ oid, repo }, { client, report }) =>
      void client.request('openCompare', { left: currentVersion(repo.head)!, right: oid }).catch(report),
  },
  {
    id: 'moveBranch',
    icon: 'move-branch',
    label: ({ repo }) => `Move ${repo.head.branch} here`,
    applies: (facts) => facts.repo.head.branch !== null && !isHead(facts),
    run: ({ oid }, { start }) => void start({ type: 'moveBranch', commit: oid, keep: 'uncommitted' }),
  },
  {
    id: 'bisect',
    icon: 'find-broken',
    label: () => 'Find what broke after this',
    title: () => 'Use this when it worked at this commit and is broken now',
    applies: (facts) => facts.inHead === true && !isHead(facts) && !facts.repo.bisect,
    run: ({ oid }, { start }) => void start({ type: 'bisectStart', good: oid }),
  },
  {
    id: 'goToCommit',
    icon: 'code:location',
    label: () => 'Go to commit',
    applies: (facts) => facts.expert && !isHead(facts),
    run: ({ oid }, { start }) => void start({ type: 'checkoutCommit', commit: oid }),
  },
];

/** What the `when` clauses of the menu look at. Every key is always there, so none is left over from around it. */
export function commitContext({ repo, oid, parents, inHead, editable, expert, website }: CommitFacts): Record<string, string | boolean> {
  return {
    webviewSection: 'commit',
    preventDefaultContextMenuItems: true,
    gitplexCommit: oid,
    gitplexHead: oid === repo.head.oid,
    gitplexInHead: inHead === true,
    gitplexNotInHead: inHead === false,
    gitplexEditable: editable,
    gitplexHasParent: parents > 0,
    gitplexOnBranch: repo.head.branch !== null,
    gitplexHasHead: currentVersion(repo.head) !== null,
    gitplexExpert: expert,
    gitplexWeb: website,
  };
}
