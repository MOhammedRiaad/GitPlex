import type { OperationRequest } from '../../shared/types';
import { SUBMODULE } from '../git/trees';
import type { PlanContext } from './context';
import { blockedByChanges } from './planCombine';
import { accept, countCommits, type Planned, refuse, replacement, shorten, step, UNDO_YES } from './planning';

/**
 * Makes the files the same as in an earlier commit, with a new commit. Unlike moving the branch, this
 * keeps the history, so it’s safe for branches that others use. It also works across merges.
 */
export function planGoBack({ commit, message: text }: Extract<OperationRequest, { type: 'goBack' }>, context: PlanContext): Planned {
  const { state, target, outgoing } = context;
  const { oid: head } = state.head;
  if (!head || !target) return refuse('That commit wasn’t found.');
  if (!target.inHead) return refuse('That commit isn’t part of the current branch.', 'Switch to its branch first.');
  if (target.oid === head) return refuse('That’s the version you have now.', 'Choose an older one.');
  const blocked = blockedByChanges(state, 'which would get mixed up with the older version');
  if (blocked) return blocked;
  const changes = context.treeChanges;
  if (changes.length === 0) return refuse('Your latest commit already has the same files as that one.');
  const paths = changes.map(({ path }) => path);
  const edited = state.unstaged.map((file) => file.path);
  const clash = edited.filter((path) => paths.includes(path)).concat(replacement(edited, paths)?.slice(0, 1) ?? []);
  if (clash.length > 0) {
    return refuse(
      `You have changes in ${clash.slice(0, 5).join(', ')}${clash.length > 5 ? ` and ${clash.length - 5} more` : ''}, which this would replace.`,
      'Commit or stash them first.',
    );
  }
  const message = text.trim();
  if (!message) return refuse('Write a commit message first.');
  const nested = changes.filter(({ mode, oldMode }) => mode === SUBMODULE || oldMode === SUBMODULE).map(({ path }) => path);
  const subject = shorten(target.subject || '(no message)');
  return accept({
    title: 'Go back to an earlier version',
    summary: `Makes your files the same as in “${subject}” and saves that as a new commit. The ${countCommits(outgoing.total)} since then ${outgoing.total === 1 ? 'stays' : 'stay'} in the history, so this is safe on shared branches.`,
    steps: [
      step(['reset', '--quiet', '--keep', commit], 'Changes your files to that version. Git stops if that would overwrite an uncommitted change.'),
      step(['reset', '--quiet', '--soft', head], 'Moves the branch back to your latest commit, and keeps the older files staged.'),
      step(['commit', '--quiet', '--no-verify', '--message', message], 'Saves the older files as a new commit.'),
    ],
    risk: 'safe',
    warnings:
      nested.length > 0
        ? [`${nested.join(', ')} ${nested.length === 1 ? 'is a repository of its own, and its folder' : 'are repositories of their own, and their folders'} won’t change. Get the recorded version under Project setup afterwards.`]
        : [],
    commits: { heading: 'Commits whose changes go away', ...outgoing },
    files: { heading: 'Files that change', paths },
    undo: UNDO_YES,
    confirmLabel: 'Go back',
    label: `Go back to “${subject}”`,
    doneMessage: `Your files are the same as in “${subject}” again.`,
    state,
  });
}
