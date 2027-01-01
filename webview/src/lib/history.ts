import type { CommitSummary } from '../../../src/shared/types';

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
