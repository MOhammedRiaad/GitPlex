import { useCallback, useRef } from 'react';
import type { CommitSummary, RebaseItem, RepoState } from '../../../src/shared/types';
import { needsNothingUnderWay } from './actions';
import { useClient } from './host';
import { useOperations } from './operations';

/** How many commits the list starts with, and how many more each time. */
export const EDIT_STEP = 20;

/** Items for the request, oldest first, and the commit they’re built on. `commits` is newest first. */
export function keepAll(commits: readonly CommitSummary[]): { base: string | null; items: RebaseItem[] } {
  return {
    base: commits.at(-1)!.parents[0] ?? null,
    items: commits.map((commit) => ({ commit: commit.oid, action: 'pick' as const })).reverse(),
  };
}

/** Opens the latest commits to change them, or says why that isn’t possible. */
export function useEditCommits(repo: RepoState): () => void {
  const client = useClient();
  const { start, report, explain } = useOperations();
  // A second click must not open a second dialog.
  const asking = useRef(false);

  return useCallback(() => {
    if (asking.current) return;
    const underWay = needsNothingUnderWay(repo);
    if (!repo.head.oid) return explain('There are no commits to edit yet.', 'Make your first commit first.');
    if (underWay) return explain(underWay);
    asking.current = true;
    void client
      .request('getEditableCommits', {})
      .then(
        ({ commits, stop, merge }) => {
          if (commits.length > 0) {
            const shown = commits.slice(0, EDIT_STEP);
            void start({ type: 'rebase', ...keepAll(shown) }, { commits, end: { stop, ...(merge === undefined ? {} : { merge }) } });
          } else if (stop === 'merge') {
            explain('Your latest commit is a merge, and GitPlex can only edit commits that were made after one.');
          } else if (stop === 'shallow') {
            explain('This copy of the project doesn’t have older commits.', 'Get the full history first. There’s a link for that above the commit graph.');
          } else {
            explain('There are no commits to edit yet.', 'Make your first commit first.');
          }
        },
        report,
      )
      .finally(() => {
        asking.current = false;
      });
  }, [client, repo, start, report, explain]);
}
