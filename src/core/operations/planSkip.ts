import { createHash } from 'node:crypto';
import type { OperationRequest } from '../../shared/types';
import { SKIP_LIST } from '../git/blame';
import { withLine } from '../git/ignoring';
import type { PlanContext } from './context';
import { accept, type Planned, refuse, UNDO_YES } from './planning';

/** Adds a commit to the list that “Who changed this?” looks past. */
export function planSkipInBlame(_request: Extract<OperationRequest, { type: 'skipInBlame' }>, { state, target, skipList }: PlanContext): Planned {
  if (!target || !skipList) return refuse('That commit wasn’t found.');
  const { content, unusable, commits } = skipList;
  const subject = target.subject || '(no message)';
  if (commits.includes(target.oid)) return refuse(`“${subject}” is already on the list.`);
  if (unusable === 'link') return refuse(`${SKIP_LIST} is a link or a folder.`, 'Replace it with a normal file first.');
  if (unusable === 'too-large') return refuse(`${SKIP_LIST} is too large to update safely.`);
  if (unusable === 'encoding') return refuse(`Git can’t read ${SKIP_LIST}, because it’s saved as UTF-16.`, 'Open it and save it as UTF-8 first.');
  // Everything after the # is only for people.
  const note = `# ${subject.replace(/[\r\n\0]/g, ' ')}`;
  return accept({
    title: 'Skip a commit when you look who changed something',
    summary: `Adds “${subject}” to the file ${SKIP_LIST}. Its lines then show who wrote them before. That’s for commits that only changed the formatting. GitHub and GitLab use this file too.`,
    steps: [],
    writes: { path: SKIP_LIST, content: withLine(withLine(content, note), target.oid) },
    risk: 'safe',
    warnings: target.inHead ? [] : ['This commit isn’t part of the current branch, so it changes nothing here.'],
    undo: UNDO_YES,
    confirmLabel: 'Skip this commit',
    label: `Skip “${subject}” in blame`,
    doneMessage: `“${subject}” is on the list. Commit ${SKIP_LIST} to share it.`,
    seal: content ? createHash('sha256').update(content).digest('hex').slice(0, 16) : 'missing',
    state,
  });
}
