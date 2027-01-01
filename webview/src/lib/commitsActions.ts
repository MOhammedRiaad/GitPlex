import type { CommitSummary, RepoState } from '../../../src/shared/types';
import type { IconName } from '../components/Icon';
import type { Tools } from './commitActions';
import { capitalize, combinedMessage, joinMessages } from './format';
import { combineRequest, NOT_EDITABLE, type NotEditable } from './history';

/** What can be done with several commits at once, for the buttons of the panel and for the menu. */

export interface CommitsFacts {
  repo: RepoState;
  /** Newest first, as listed. At least two. */
  commits: readonly CommitSummary[];
  /** The latest commits without a gap are combined at once, and others in the editor. Null when they can’t be. */
  combine: 'latest' | 'editor' | null;
  revert: boolean;
  copy: boolean;
  /** The latest commits down to the oldest chosen one, newest first. Empty when they can’t be combined. */
  line: readonly CommitSummary[];
  /** Why something is left out. */
  reasons: string[];
}

export interface CommitsSource {
  repo: RepoState;
  commits: readonly CommitSummary[];
  /** Null when the loaded commits don’t say. */
  inHead(commit: CommitSummary): boolean | null;
  /** The commits that can be edited, newest first, and the position of each. */
  editable: readonly CommitSummary[];
  position: ReadonlyMap<string, number>;
  whyNot(oid: string): NotEditable | null;
}

export function commitsFacts({ repo, commits, inHead, editable, position, whyNot }: CommitsSource): CommitsFacts {
  const branch = repo.head.branch === null ? 'the current commit' : `“${repo.head.branch}”`;
  const named = ({ subject }: CommitSummary) => `“${subject || '(no message)'}”`;
  const here = commits.map(inHead);
  const within = here.includes(true);
  const outside = here.includes(false);
  const merge = commits.find(({ parents }) => parents.length > 1);
  const stuck = commits.findLast(({ oid }) => !position.has(oid));
  const revert = !outside;
  const copy = !within && !merge;
  const line = !outside && !merge && !stuck ? editable.slice(0, Math.max(...commits.map(({ oid }) => position.get(oid)!)) + 1) : [];
  const combine = line.length === 0 ? null : line.length === commits.length ? ('latest' as const) : ('editor' as const);

  const reasons: string[] = [];
  if (within && outside) {
    reasons.push(`Some of these are in ${branch} and some aren’t, so they can’t be reverted or copied together.`);
    reasons.push(merge ? `${named(merge)} is a merge, so these can’t be combined.` : `Only commits that are all in ${branch} can be combined.`);
  } else if (outside) {
    const which = here.every((value) => value === false) ? `These aren’t in ${branch}, so they` : `${named(commits[here.indexOf(false)]!)} isn’t in ${branch}, so these`;
    reasons.push(`${which} can’t be combined or reverted.`);
    if (merge) reasons.push(`${named(merge)} is a merge, so these can’t be copied.`);
  } else {
    if (within) {
      reasons.push(
        here.every((value) => value === true)
          ? `${capitalize(branch)} already has these, so there’s nothing to copy.`
          : `${capitalize(branch)} already has ${named(commits[here.indexOf(true)]!)}, so these can’t be copied together.`,
      );
    }
    if (merge) {
      reasons.push(`${named(merge)} is a merge, so these can’t be combined${within ? '' : ' or copied'}.`);
    } else if (stuck) {
      const why = whyNot(stuck.oid);
      reasons.push(
        why
          ? `Combining ${named(stuck)} isn’t possible. ${NOT_EDITABLE[why]}`
          : 'GitPlex can’t tell from here whether these can be combined. Select them in the full graph for that.',
      );
    }
  }
  return { repo, commits, combine, revert, copy, line, reasons };
}

export type CommitsTools = Tools & {
  /** False when something else was started, or a dialog was opened, while the messages were read. */
  idle(): boolean;
};

export interface CommitsAction {
  id: string;
  icon: IconName;
  label(facts: CommitsFacts): string;
  applies(facts: CommitsFacts): boolean;
  run(facts: CommitsFacts, tools: CommitsTools): void;
  /** Changes nothing, so it can be done while something else runs. */
  whileBusy?: true;
}

/** A few at a time, so that 200 commits don’t start 200 reads at once. */
async function readMessages(client: CommitsTools['client'], commits: readonly CommitSummary[]) {
  const messages: { subject: string; body: string }[] = [];
  for (let at = 0; at < commits.length; at += 4) {
    messages.push(...(await Promise.all(commits.slice(at, at + 4).map(({ oid }) => client.request('getCommit', { oid })))));
  }
  return messages;
}

const ids = ({ commits }: CommitsFacts) => commits.map(({ oid }) => oid);

export const COMMITS_ACTIONS: readonly CommitsAction[] = [
  {
    id: 'combine',
    icon: 'combine-commits',
    label: () => 'Combine into one',
    applies: ({ combine }) => combine !== null,
    run: ({ commits, combine, line }, { client, start, report, idle }) => {
      // In the order of the history. Search results are listed by date, which can be another order.
      const chosen = new Set(commits.map(({ oid }) => oid));
      const ordered = line.filter(({ oid }) => chosen.has(oid));
      const oldest = ordered.at(-1)!;
      void readMessages(client, combine === 'latest' ? [oldest] : ordered.reverse()).then(([first, ...newer]) => {
        if (!idle()) return;
        if (combine === 'latest') {
          void start({ type: 'combineCommits', commit: oldest.oid, message: combinedMessage(first!, line) });
        } else {
          void start({ type: 'rebase', ...combineRequest(line, chosen, joinMessages(first!, newer)) }, { commits: line });
        }
      }, report);
    },
  },
  {
    id: 'revert',
    icon: 'revert',
    label: () => 'Revert these commits',
    applies: ({ revert }) => revert,
    run: (facts, { start }) => void start({ type: 'revertCommits', commits: ids(facts) }, { commits: facts.commits }),
  },
  {
    id: 'copy',
    icon: 'copy-commit',
    label: ({ repo }) => `Copy to ${repo.head.branch ?? 'the current commit'}`,
    applies: ({ copy }) => copy,
    run: (facts, { start }) => void start({ type: 'copyCommits', commits: ids(facts) }, { commits: facts.commits }),
  },
  {
    id: 'compare',
    whileBusy: true,
    icon: 'code:git-compare',
    label: () => 'Compare the two',
    applies: ({ commits }) => commits.length === 2,
    run: ({ commits }, { client, report }) => void client.request('openCompare', { left: commits[1]!.oid, right: commits[0]!.oid }).catch(report),
  },
  {
    id: 'copyIds',
    whileBusy: true,
    icon: 'code:copy',
    label: () => 'Copy their IDs',
    applies: () => true,
    run: (facts, { client, report }) => void client.request('copyIds', { commits: ids(facts) }).catch(report),
  },
];

/** What the `when` clauses of the menu look at. */
export function commitsContext({ combine, revert, copy, commits }: CommitsFacts): Record<string, string | boolean> {
  return {
    webviewSection: 'commits',
    preventDefaultContextMenuItems: true,
    gitplexCanCombine: combine !== null,
    gitplexCanRevert: revert,
    gitplexCanCopy: copy,
    gitplexTwo: commits.length === 2,
  };
}
