import type { CommitSummary } from '../../../src/shared/types';

/** Every loaded commit that `oid` builds on, and itself. `commits` has children before parents. */
export function ancestors(commits: readonly CommitSummary[], oid: string | null): Set<string> {
  const reached = new Set(oid ? [oid] : []);
  for (const commit of commits) {
    if (reached.has(commit.oid)) for (const parent of commit.parents) reached.add(parent);
  }
  return reached;
}

/** The commits from `head` down to `oid`, newest first, or null when a merge is in the way. */
export function lineBetween(commits: readonly CommitSummary[], head: string | null, oid: string): CommitSummary[] | null {
  const byOid = new Map(commits.map((commit) => [commit.oid, commit]));
  const line: CommitSummary[] = [];
  for (let next = head; next !== null; ) {
    const commit = byOid.get(next);
    if (!commit || commit.parents.length > 1) return null;
    line.push(commit);
    if (commit.oid === oid) return line;
    next = commit.parents[0] ?? null;
  }
  return null;
}
