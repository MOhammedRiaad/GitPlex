import type { CommitSummary, RebaseItem } from '../../../src/shared/types';

/**
 * The commits from `head` down to `oid`, newest first, or null when a merge is in the way. With `merges`,
 * it goes on along the first parents instead, and leaves out what came in through them.
 */
export function lineBetween(
  commits: readonly CommitSummary[],
  head: string | null,
  oid: string,
  maxLength = commits.length,
  merges = false,
): CommitSummary[] | null {
  const byOid = new Map(commits.map((commit) => [commit.oid, commit]));
  const visited = new Set<string>();
  const line: CommitSummary[] = [];
  for (let next = head; next !== null; ) {
    if (visited.has(next) || line.length >= maxLength) return null;
    visited.add(next);
    const commit = byOid.get(next);
    if (!commit || (!merges && commit.parents.length > 1)) return null;
    line.push(commit);
    if (commit.oid === oid) return line;
    next = commit.parents[0] ?? null;
  }
  return null;
}

export type NotEditable = 'merge' | 'behind-merge' | 'too-far';

export const NOT_EDITABLE: Record<NotEditable, string> = {
  merge: 'A merge can’t be edited.',
  'behind-merge': 'This commit can’t be edited, because there’s a merge after it.',
  'too-far': 'This commit is too far back to edit. GitPlex can edit the latest 100.',
};

/**
 * Why a commit that `head` has can’t be edited: one of the latest `maxLength` on a line without merges can.
 * Null when it can, and when the loaded commits don’t say.
 */
export function whyNotEditable(commits: readonly CommitSummary[], head: string | null, oid: string, maxLength: number): NotEditable | null {
  const byOid = new Map(commits.map((commit) => [commit.oid, commit]));
  const selected = byOid.get(oid);
  if (!selected) return null;
  if (selected.parents.length > 1) return 'merge';
  let next = head;
  for (let seen = 0; seen < maxLength; seen++) {
    const commit = next === null ? undefined : byOid.get(next);
    if (!commit) return null;
    // Newer than this merge it isn’t, or the walk would have met it already.
    if (commit.parents.length > 1) return 'behind-merge';
    if (commit.oid === oid) return null;
    next = commit.parents[0] ?? null;
  }
  return 'too-far';
}

/**
 * Every loaded commit that `head` has, through all parents. Null when `head` isn’t loaded. Git lists every
 * commit before its parents, so with `head` loaded, a loaded commit that isn’t reached isn’t in its history.
 */
export function historyOfHead(commits: readonly CommitSummary[], head: string | null): Set<string> | null {
  const byOid = new Map(commits.map((commit) => [commit.oid, commit]));
  if (head === null || !byOid.has(head)) return null;
  const reached = new Set([head]);
  const waiting = [head];
  while (waiting.length > 0) {
    for (const parent of byOid.get(waiting.pop()!)?.parents ?? []) {
      if (reached.has(parent)) continue;
      reached.add(parent);
      waiting.push(parent);
    }
  }
  return reached;
}

/** The commits that can be edited, newest first: the latest `maxLength` from `head` without a merge. */
export function editableLine(commits: readonly CommitSummary[], head: string | null, maxLength: number): CommitSummary[] {
  const byOid = new Map(commits.map((commit) => [commit.oid, commit]));
  const line: CommitSummary[] = [];
  for (let next = head; next !== null && line.length < maxLength; ) {
    const commit = byOid.get(next);
    if (!commit || commit.parents.length > 1) break;
    line.push(commit);
    next = commit.parents[0] ?? null;
  }
  return line;
}

/**
 * The request that turns the chosen commits into one, at the place of the oldest. The others stay in their
 * order, after it. `line` is newest first, down to the oldest chosen one.
 */
export function combineRequest(line: readonly CommitSummary[], chosen: ReadonlySet<string>, message: string): { base: string | null; items: RebaseItem[] } {
  const [oldest, ...newer] = [...line].reverse();
  const as = (action: RebaseItem['action']) => ({ oid }: CommitSummary) => ({ commit: oid, action });
  return {
    base: oldest!.parents[0] ?? null,
    items: [
      { commit: oldest!.oid, action: 'reword', message },
      ...newer.filter(({ oid }) => chosen.has(oid)).map(as('fixup')),
      ...newer.filter(({ oid }) => !chosen.has(oid)).map(as('pick')),
    ],
  };
}
