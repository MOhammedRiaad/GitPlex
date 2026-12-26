import type { OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { type Planned, refuse, shorten } from './planning';

/** Actions that build the commit they name again, or that go by what it changed. */
const NEED_PARENT: readonly OperationRequest['type'][] = [
  'revert',
  'cherryPick',
  'pickFiles',
  'changeAuthor',
  'splitCommit',
  'addToCommit',
  'moveCommits',
  'combineCommits',
];

/**
 * In a copy without older commits, Git takes the oldest one for the first of the project. Building that one
 * again would cut the branch off from its history, without a word, and reverting it would delete every file.
 */
export function blockedByCutOff(request: OperationRequest, { cutOff, headCommit, target, range, copying, reverting }: PlanContext): Planned | null {
  if (cutOff.size === 0) return null;
  const commits =
    request.type === 'uncommit' || (request.type === 'commit' && request.amend)
      ? [headCommit]
      : request.type === 'rebase'
        ? [request.base === null ? range[0] : null]
        : request.type === 'copyCommits'
          ? (copying?.found ?? [])
          : request.type === 'revertCommits'
            ? reverting
            : NEED_PARENT.includes(request.type)
              ? [target]
              : [];
  const oldest = commits.find((commit) => commit && cutOff.has(commit.oid));
  if (!oldest) return null;
  return refuse(
    `“${shorten(oldest.subject || '(no message)')}” is the oldest commit in this copy of the project, so Git can’t tell what came before it.`,
    'Get the full history first. There’s a link for that above the commit graph.',
  );
}
