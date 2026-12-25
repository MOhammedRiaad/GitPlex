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
